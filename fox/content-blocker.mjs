import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getDomain } from "tldts";

import { createPopupMatcher, parsePopupRule } from "./popup-rules.mjs";

export const FILTER_LISTS = Object.freeze([
  { name: "easylist", url: "https://easylist.to/easylist/easylist.txt" },
  { name: "easyprivacy", url: "https://easylist.to/easylist/easyprivacy.txt" },
  // uBlock Origin's own lists. They use extra syntax (scriptlets, redirects, removeparam, ...) that the
  // parser below skips line by line; the Unbreak list's exception rules reduce breakage.
  { name: "ublock-filters", url: "https://ublockorigin.github.io/uAssets/filters/filters.txt" },
  { name: "ublock-privacy", url: "https://ublockorigin.github.io/uAssets/filters/privacy.txt" },
  { name: "ublock-badware", url: "https://ublockorigin.github.io/uAssets/filters/badware.txt" },
  { name: "ublock-unbreak", url: "https://ublockorigin.github.io/uAssets/filters/unbreak.txt" }
]);
// Lists whose blocked hosts count as trackers in Shield's statistics.
const TRACKER_LISTS = new Set(["easyprivacy", "ublock-privacy"]);
// Fanboy's Annoyance List (pop-ups, newsletter prompts, social widgets); used with the pop-up and overlay blocker.
export const ANNOYANCE_LISTS = Object.freeze([
  { name: "fanboy-annoyance", url: "https://secure.fanboy.co.nz/fanboy-annoyance.txt" }
]);
// EasyList Cookie List (Fanboy's Cookiemonster): hides consent banners and blocks their scripts.
export const COOKIE_LISTS = Object.freeze([
  { name: "easylist-cookie", url: "https://secure.fanboy.co.nz/fanboy-cookiemonster.txt" }
]);
// Which lists are worth downloading for the protections that are on. A list nobody uses is never
// fetched; the pop-up blocker draws on all three, because pop-up rules live in each of them.
export const wantedFilterLists = prefs => ({
  filters: Boolean(prefs.contentBlocking || prefs.popupBlocker),
  cookies: Boolean(prefs.cookieBanners || prefs.popupBlocker),
  annoyances: Boolean(prefs.overlayBlocker || prefs.popupBlocker)
});
// Adblock Plus / uBlock extensions to CSS that browsers can't apply as a stylesheet.
const PROCEDURAL = /:-abp-|:has-text\(|:xpath\(|:matches-|:upward\(|:remove\(|:remove-attr\(|:remove-class\(|:style\(|:min-text-length|:watch-attr|:others\(|:if\(|:if-not\(|:nth-ancestor|:spath|:contains\(|:not\(\s*:(?:has-text|matches-|xpath|upward)/u;
const REFRESH_MS = 4 * 24 * 60 * 60 * 1000;
const SAFE_OPTIONS = new Set([
  "third-party", "3p", "script", "image", "stylesheet", "css", "xmlhttprequest", "xhr", "subdocument", "frame",
  "ping", "media", "font", "other", "websocket", "object", "important", "all"
]);
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/u;
const SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "edu", "ac", "or", "ne", "go", "mil", "gv", "nic", "ltd", "plc"]);

// Reads host-anchored network rules ("||ads.example^" and "@@||cdn.example^") from Adblock Plus syntax.
// Path patterns, cosmetic rules, and rules scoped to particular sites are skipped on purpose.
function parseCosmetic(line, cosmetic) {
  const exception = line.includes("#@#");
  const marker = exception ? "#@#" : "##";
  const at = line.indexOf(marker);
  const domainPart = line.slice(0, at);
  const selector = line.slice(at + marker.length).trim();
  // Scriptlets (+js), HTML filters (^), procedural and style-injecting selectors can't be a plain stylesheet.
  if (!selector || selector.startsWith("+js") || selector.startsWith("^") || PROCEDURAL.test(selector) || /[{}\\]/u.test(selector)) return;
  const domains = domainPart ? domainPart.split(",").map(item => item.trim().toLowerCase()).filter(Boolean) : [];
  // Rules limited by "~domain" (everywhere except) are skipped to keep matching simple and safe.
  if (domains.some(domain => domain.startsWith("~") || !HOST.test(domain))) return;
  if (exception) {
    if (!domains.length) cosmetic.genericExceptions.add(selector);
    for (const domain of domains) (cosmetic.exceptions.get(domain) ?? cosmetic.exceptions.set(domain, new Set()).get(domain)).add(selector);
  } else if (!domains.length) {
    cosmetic.generic.add(selector);
  } else {
    for (const domain of domains) (cosmetic.specific.get(domain) ?? cosmetic.specific.set(domain, new Set()).get(domain)).add(selector);
  }
}

// Adblock Plus lists start with "[Adblock"; uBlock Origin's start with "! Title:" comments.
export function looksLikeFilterList(text) {
  if (typeof text !== "string" || text.length > 40_000_000) return false;
  const head = text.slice(0, 2048);
  return head.startsWith("[Adblock") || /^! (?:Title|Checksum|Version|Expires|Homepage):/mu.test(head);
}

export function emptyCosmetic() {
  return { generic: new Set(), genericExceptions: new Set(), specific: new Map(), exceptions: new Map() };
}

// uBlock Origin / Adblock Plus network options this blocker can honour. Anything else on a rule
// ($redirect, $removeparam, $domain, $csp, $badfilter, $denyallow, $header, ...) skips the whole rule.
// Rules with the $popup option go to a separate pop-up matcher (popup-rules.mjs) and are never network rules.
export function parseFilterList(text) {
  const hosts = new Set();
  const exceptions = new Set();
  const cosmetic = emptyCosmetic();
  const popups = { blocks: [], allows: [] };
  for (const raw of String(text).split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || line.startsWith("!") || line.startsWith("[")) continue;
    if (line.includes("##") || line.includes("#@#")) {
      // #?# (procedural), #$# (style injection), #%# (scriptlet) and their exceptions are not applied.
      if (!/#[?$%]#|#@[?$%]#/u.test(line)) parseCosmetic(line, cosmetic);
      continue;
    }
    if (line.includes("#")) continue;
    if (line.includes("popup")) {
      const popup = parsePopupRule(line);
      if (popup) {
        (popup.exception ? popups.allows : popups.blocks).push(popup);
        continue;
      }
    }
    const exception = line.startsWith("@@");
    const rule = exception ? line.slice(2) : line;
    const match = /^\|\|([^/^$*|]+)\^(?:\$(.*))?$/u.exec(rule);
    if (!match) continue;
    const host = match[1].toLowerCase();
    if (!HOST.test(host)) continue;
    const options = match[2] ? match[2].split(",").map(option => option.trim().toLowerCase()) : [];
    if (!options.every(option => SAFE_OPTIONS.has(option))) continue;
    (exception ? exceptions : hosts).add(host);
  }
  return { hosts, exceptions, cosmetic, popups };
}

function hostAndParents(hostname) {
  const labels = String(hostname ?? "").toLowerCase().split(".");
  return labels.map((_label, index) => labels.slice(index).join(".")).slice(0, -1);
}

// One rule per selector: Chromium indexes plain rules by their id/class, so thousands of them
// stay cheap, and a selector the browser doesn't support only drops its own rule.
function hideRules(selectors) {
  return [...selectors].map(selector => `${selector}{display:none!important}`).join("\n");
}

// Builds element-hiding CSS for a page: generic rules plus rules for its host, minus exceptions.
export function createCosmeticFilter(cosmetic = emptyCosmetic()) {
  const generic = [...cosmetic.generic].filter(selector => !cosmetic.genericExceptions.has(selector));
  const genericCss = hideRules(generic);
  return {
    size: generic.length,
    cssFor(hostname) {
      const hosts = hostAndParents(hostname);
      const excluded = new Set(hosts.flatMap(host => [...(cosmetic.exceptions.get(host) ?? [])]));
      const specific = hosts.flatMap(host => [...(cosmetic.specific.get(host) ?? [])]).filter(selector => !excluded.has(selector));
      const base = excluded.size ? hideRules(generic.filter(selector => !excluded.has(selector))) : genericCss;
      return [base, hideRules(specific)].filter(Boolean).join("\n");
    }
  };
}

function mergeCosmetic(target, source) {
  for (const selector of source.generic) target.generic.add(selector);
  for (const selector of source.genericExceptions) target.genericExceptions.add(selector);
  for (const key of ["specific", "exceptions"]) {
    for (const [domain, selectors] of source[key]) {
      const set = target[key].get(domain) ?? target[key].set(domain, new Set()).get(domain);
      for (const selector of selectors) set.add(selector);
    }
  }
}

export function siteOf(host) {
  const clean = String(host ?? "").toLowerCase().replace(/\.$/u, "");
  if (!clean || /^[\d.]+$/u.test(clean) || clean.includes(":")) return clean;
  const domain = getDomain(clean, { allowPrivateDomains: true });
  if (domain) return domain;
  const labels = clean.split(".");
  if (labels.length <= 2) return clean;
  const last = labels.at(-1);
  const second = labels.at(-2);
  const keep = last.length === 2 && SECOND_LEVEL.has(second) ? 3 : 2;
  return labels.slice(-keep).join(".");
}

function suffixes(host) {
  const labels = host.split(".");
  return labels.map((_label, index) => labels.slice(index).join(".")).slice(0, -1);
}

export function createBlocker({ hosts = new Set(), exceptions = new Set(), cosmetic = emptyCosmetic(), trackerHosts = new Set(), popups = { blocks: [], allows: [] } } = {}) {
  const cosmeticFilter = createCosmeticFilter(cosmetic);
  return {
    size: hosts.size,
    // Rules with the $popup option: they decide on new tabs and windows only, never on subresources.
    popupMatcher: createPopupMatcher(popups, { siteOf }),
    popupSize: popups.blocks.length,
    // True when a URL is on a listed ad network host (used to close pop-ups that redirect to one).
    isAdUrl(url) {
      let host;
      try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
      const candidates = suffixes(host);
      if (candidates.some(candidate => exceptions.has(candidate))) return false;
      return candidates.some(candidate => hosts.has(candidate));
    },
    cosmeticSize: cosmeticFilter.size,
    cosmeticCss: hostname => cosmeticFilter.cssFor(hostname),
    categoryFor(request) {
      if (!this.shouldBlock(request)) return null;
      return suffixes(new URL(request.url).hostname.toLowerCase()).some(host => trackerHosts.has(host)) ? "trackers" : "ads";
    },
    // True when a third-party subresource request goes to a listed ad or tracker host.
    shouldBlock({ url, pageUrl, resourceType }) {
      if (resourceType === "mainFrame") return false;
      let request;
      let page;
      try {
        request = new URL(url);
        page = new URL(pageUrl);
      } catch {
        return false;
      }
      if (!/^(https?|wss?):$/u.test(request.protocol) || !/^https?:$/u.test(page.protocol)) return false;
      const host = request.hostname.toLowerCase();
      if (siteOf(host) === siteOf(page.hostname)) return false;
      const candidates = suffixes(host);
      if (candidates.some(candidate => exceptions.has(candidate))) return false;
      return candidates.some(candidate => hosts.has(candidate));
    }
  };
}

// Downloads and caches the filter lists; builds a blocker from whatever is cached.
export function createFilterListStore({ directory, fetchImpl = fetch, now = Date.now, lists = FILTER_LISTS }) {
  const file = name => join(directory, `${name}.txt`);

  async function cachedAge() {
    const times = await Promise.all(lists.map(list => stat(file(list.name)).then(info => info.mtimeMs, () => 0)));
    return now() - Math.min(...times);
  }

  return {
    async load() {
      const combined = { hosts: new Set(), exceptions: new Set(), cosmetic: emptyCosmetic(), trackerHosts: new Set(), popups: { blocks: [], allows: [] } };
      let found = 0;
      for (const list of lists) {
        try {
          const parsed = parseFilterList(await readFile(file(list.name), "utf8"));
          for (const host of parsed.hosts) {
            combined.hosts.add(host);
            if (TRACKER_LISTS.has(list.name)) combined.trackerHosts.add(host);
          }
          for (const host of parsed.exceptions) combined.exceptions.add(host);
          mergeCosmetic(combined.cosmetic, parsed.cosmetic);
          combined.popups.blocks.push(...parsed.popups.blocks);
          combined.popups.allows.push(...parsed.popups.allows);
          found++;
        } catch {
          // Not downloaded yet.
        }
      }
      return found ? createBlocker(combined) : null;
    },
    async needsUpdate() {
      return (await cachedAge()) > REFRESH_MS;
    },
    // Returns true when at least one list was refreshed.
    async update() {
      await mkdir(directory, { recursive: true });
      let updated = false;
      for (const list of lists) {
        try {
          const response = await fetchImpl(list.url, { signal: AbortSignal.timeout(30_000) });
          if (!response.ok) continue;
          const text = await response.text();
          if (!looksLikeFilterList(text)) continue;
          const temporary = `${file(list.name)}.tmp`;
          await writeFile(temporary, text);
          await rename(temporary, file(list.name));
          updated = true;
        } catch {
          // Offline or list unavailable: keep the cached copy.
        }
      }
      return updated;
    }
  };
}
