// The one place that uses the Ghostery engine (vendor/adblocker): builds it from filter lists, saves and
// reads it as bytes, and answers for one request at a time. Free of Electron, so it runs in a worker and in tests.
import { createHash } from "node:crypto";

import { networkRule, ruleOptions } from "./ad-rules-text.mjs";
import { FiltersEngine, NetworkFilter, Request } from "./vendor/adblocker/adblocker.mjs";

// Goes up whenever the same lists should give a different result, so saved bytes are built again.
export const AD_ENGINE_FORMAT = 3;
const HASH_BYTES = 32;
const HEADER_FIELDS = 4; // format, number of rules, number of tracker ids, number of page exception ids
const PAGES_REMEMBERED = 64;

const CONFIG = {
  integrityCheck: false, // the bytes are checked by SHA-256 before they are read; a second sum in JavaScript only holds the browser up
  loadCosmeticFilters: false, loadCSPFilters: false, loadExceptionFilters: true, loadExtendedSelectors: false, enableHtmlFiltering: false,
  enableMutationObserver: false, enableCompression: false, enableOptimizations: false, loadPreprocessors: false, debug: false
};

// Electron's name for a kind of request -> the engine's.
const REQUEST_TYPES = {
  subFrame: "sub_frame", stylesheet: "stylesheet", script: "script", image: "image", font: "font", object: "object", xhr: "xhr", ping: "ping",
  media: "media", webSocket: "websocket", cspReport: "csp_report", other: "other"
};

const hashOf = bytes => createHash("sha256").update(bytes).digest();
const never = () => false;

//   lists: [{ text, trackers }], trackers: true for lists whose rules count as trackers
// Takes a second or two with the real lists, so it belongs in a worker.
export function buildAdEngine(lists) {
  const filters = new Map(); // id -> filter, which also drops doubles between lists
  const trackerIds = new Set();
  const pageExceptionIds = new Set();
  for (const { text, trackers = false } of lists) {
    for (const line of String(text).split("\n")) {
      const rule = networkRule(line);
      const filter = rule && NetworkFilter.parse(rule);
      if (!filter) continue;
      const id = filter.getId();
      filters.set(id, filter);
      if (trackers) trackerIds.add(id);
      if (filter.isException() && ruleOptions(rule).options.some(option => /^doc(?:ument)?$/iu.test(option))) pageExceptionIds.add(id);
    }
  }
  const engine = new FiltersEngine({ networkFilters: [...filters.values()], config: CONFIG });
  const header = new Uint32Array([AD_ENGINE_FORMAT, filters.size, trackerIds.size, pageExceptionIds.size, ...trackerIds, ...pageExceptionIds]);
  const content = Buffer.concat([Buffer.from(header.buffer), engine.serialize()]);
  return new Uint8Array(Buffer.concat([hashOf(content), content]));
}

// The engine from saved bytes, or null when they are damaged or from another version.
export function readAdEngine(bytes) {
  try {
    const content = bytes.subarray(HASH_BYTES);
    if (!hashOf(content).equals(bytes.subarray(0, HASH_BYTES))) return null;
    const numbers = (from, count) => new Uint32Array(content.slice(from * 4, (from + count) * 4).buffer);
    const [format, size, trackers, pages] = numbers(0, HEADER_FIELDS);
    if (format !== AD_ENGINE_FORMAT) return null;
    return {
      size,
      trackerIds: new Set(numbers(HEADER_FIELDS, trackers)),
      pageExceptionIds: new Set(numbers(HEADER_FIELDS + trackers, pages)),
      engine: FiltersEngine.deserialize(content.slice((HEADER_FIELDS + trackers + pages) * 4))
    };
  } catch {
    return null;
  }
}

// The address of the frame that asks for something, from Electron's details; "" when there is none.
export function askingFrameUrl(details) {
  try {
    // A frame that is being opened still has its old address: the one around it is asking.
    let frame = details.resourceType === "subFrame" ? details.frame?.parent : details.frame;
    while (frame && !/^https?:/iu.test(frame.url)) frame = frame.parent;
    return frame?.url ?? "";
  } catch {
    return ""; // the frame has gone
  }
}

const LET_THROUGH = Object.freeze({ category: null, excepted: false });

// Rules look at the start of an address only. Some patterns in the lists take time that grows with the square
// of its length, this runs on the browser's own thread, and a page can ask for addresses of any length.
const ADDRESS_LIMIT = 4096;
const shortened = url => (typeof url === "string" && url.length > ADDRESS_LIMIT ? url.slice(0, ADDRESS_LIMIT) : url);

export function createAdMatcher({ engine, size, trackerIds, pageExceptionIds }, { siteOf }) {
  const pages = new Map(); // page address -> what the lists say about the whole page

  function pageRules(pageUrl) {
    const known = pages.get(pageUrl);
    if (known) return known;
    const request = Request.fromRawDetails({ url: pageUrl, sourceUrl: pageUrl, type: "main_frame" });
    const open = engine.exceptions.matchAll(request, never).some(filter => pageExceptionIds.has(filter.getId()));
    const hiding = engine.hideExceptions.matchAll(request, never);
    const rules = {
      open,
      hiding: {
        generic: !open && !hiding.some(filter => filter.isGenericHide()),
        specific: !open && !hiding.some(filter => filter.isSpecificHide())
      }
    };
    if (pages.size >= PAGES_REMEMBERED) pages.delete(pages.keys().next().value);
    pages.set(pageUrl, rules);
    return rules;
  }

  return {
    size,
    // category: "ads" or "trackers" for a request to block, otherwise null.
    // excepted: a rule would have blocked it, but the lists make an exception.
    //   pageUrl: the page in the tab; frameUrl: the frame that asks, when it is another one
    judge({ resourceType, ...addresses }) {
      const type = REQUEST_TYPES[resourceType];
      const [url, pageUrl, frameUrl] = [addresses.url, addresses.pageUrl, addresses.frameUrl].map(shortened);
      if (!type || !/^(?:https?|wss?):/iu.test(url ?? "") || !/^https?:/iu.test(pageUrl ?? "")) return LET_THROUGH;
      try {
        // A page's requests to its own site are left alone, as they always were.
        if (siteOf(new URL(url).hostname) === siteOf(new URL(pageUrl).hostname)) return LET_THROUGH;
        if (pageRules(pageUrl).open) return LET_THROUGH;
        // Frames without an address of their own (about:blank, srcdoc) belong to the page.
        const sourceUrl = /^https?:/iu.test(frameUrl ?? "") ? frameUrl : pageUrl;
        const { match, filter, exception } = engine.match(Request.fromRawDetails({ url, sourceUrl, type }));
        if (!match) return exception ? { category: null, excepted: true } : LET_THROUGH;
        return { category: trackerIds.has(filter.getId()) ? "trackers" : "ads", excepted: false };
      } catch {
        return LET_THROUGH; // an address nobody can read
      }
    },
    // Which hiding rules may be used on a page.
    hidingFor(pageUrl) {
      try {
        return pageRules(shortened(pageUrl)).hiding;
      } catch {
        return { generic: true, specific: true };
      }
    }
  };
}
