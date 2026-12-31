import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getDomain } from "tldts";

import { applyConditions, expandIncludes, includedFiles } from "./ad-rules-text.mjs";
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
// Request types a rule can be limited to, as bits matching Electron's details.resourceType values.
const TYPE_BITS = { mainFrame: 1, subFrame: 2, stylesheet: 4, script: 8, image: 16, font: 32, object: 64, xhr: 128, ping: 256, cspReport: 512, media: 1024, webSocket: 2048, other: 4096 };
const ALL_TYPES = 8191;
// Filter-list option name -> bits. "other" also covers CSP reports, which lists have no name for.
const OPTION_TYPES = {
  script: TYPE_BITS.script, image: TYPE_BITS.image, stylesheet: TYPE_BITS.stylesheet, css: TYPE_BITS.stylesheet,
  xmlhttprequest: TYPE_BITS.xhr, xhr: TYPE_BITS.xhr, subdocument: TYPE_BITS.subFrame, frame: TYPE_BITS.subFrame,
  ping: TYPE_BITS.ping, media: TYPE_BITS.media, font: TYPE_BITS.font, other: TYPE_BITS.other | TYPE_BITS.cspReport,
  websocket: TYPE_BITS.webSocket, object: TYPE_BITS.object
};
const SAFE_OPTIONS = new Set(["third-party", "3p", "important", "all", ...Object.keys(OPTION_TYPES)]);
// A type option or its negation ("~image"); other options ("~third-party") stay unsupported.
const optionAllowed = option => SAFE_OPTIONS.has(option) || (option.startsWith("~") && option.slice(1) in OPTION_TYPES);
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

// A file that a list pulls in often has no heading of its own, but starts with a comment and has rules.
const looksLikeListPart = text => typeof text === "string" && text.length <= 40_000_000 && /^\s*[!\[]/u.test(text) && hasRules(text);
const hasRules = text => /^[ \t]*[^!\[\s]/mu.test(text);

export function emptyCosmetic() {
  return { generic: new Set(), genericExceptions: new Set(), specific: new Map(), exceptions: new Map() };
}

// uBlock Origin / Adblock Plus network options this blocker can honour. Anything else on a rule
// ($redirect, $removeparam, $domain, $csp, $badfilter, $denyallow, $header, ...) skips the whole rule.
// Rules with the $popup option go to a separate pop-up matcher (popup-rules.mjs) and are never network rules.
export function parseFilterList(text) {
  const hosts = new Set();
  const exceptions = new Set();
  // Only hosts whose rules are limited to some request types get an entry; a host in the Set without one
  // applies to every type, which keeps the common case free.
  const hostTypes = new Map();
  const exceptionTypes = new Map();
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
    if (!options.every(optionAllowed)) continue;
    const mask = typeMaskOf(options);
    if (!mask) continue;
    if (exception) addRule(exceptions, exceptionTypes, host, mask);
    else addRule(hosts, hostTypes, host, mask);
  }
  return { hosts, exceptions, hostTypes, exceptionTypes, cosmetic, popups };
}

// Turns "$script,~image"-style options into a type bitmask: the listed types only, or all types but
// the negated ones. No type options at all means every type.
function typeMaskOf(options) {
  let allowed = 0;
  let denied = 0;
  for (const option of options) {
    const negated = option.startsWith("~");
    const bits = OPTION_TYPES[negated ? option.slice(1) : option];
    if (!bits) continue;
    if (negated) denied |= bits;
    else allowed |= bits;
  }
  if (!allowed && !denied) return ALL_TYPES;
  return (allowed || ALL_TYPES) & ~denied;
}

// Records a rule for a host. Several rules for one host OR their types together; an all-types rule
// wins outright, so the host leaves the sparse type map.
function addRule(set, types, host, mask) {
  const known = set.has(host);
  set.add(host);
  if (mask === ALL_TYPES) {
    types.delete(host);
  } else if (!known) {
    types.set(host, mask);
  } else if (types.has(host)) {
    const merged = types.get(host) | mask;
    if (merged === ALL_TYPES) types.delete(host);
    else types.set(host, merged);
  }
}

// Does the rule on this host (a member of its Set) cover this request type bit?
const covers = (types, host, bit) => !types.has(host) || (types.get(host) & bit) !== 0;

const COSMETIC_CACHE_SIZE = 32;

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
  // Sites with a #@# exception need the whole generic sheet rebuilt (~1.5 MB), so those results are kept
  // for a few recent hostnames. Other sites reuse the shared generic string and are cheap. The cache
  // lives and dies with this filter, so a list reload (which builds a new blocker) starts it empty.
  const cache = new Map();
  return {
    size: generic.length,
    get cacheSize() { return cache.size; },
    clearCache() { cache.clear(); },
    cssFor(hostname, { generic: withGeneric = true, specific: withSpecific = true } = {}) {
      const host = String(hostname ?? "").toLowerCase();
      const key = withGeneric && withSpecific ? host : `${host} ${withGeneric} ${withSpecific}`;
      const cached = cache.get(key);
      if (cached !== undefined) {
        cache.delete(key);
        cache.set(key, cached); // most recently used goes last
        return cached;
      }
      const hosts = hostAndParents(host);
      const excluded = new Set(hosts.flatMap(host => [...(cosmetic.exceptions.get(host) ?? [])]));
      const specific = withSpecific ? hosts.flatMap(host => [...(cosmetic.specific.get(host) ?? [])]).filter(selector => !excluded.has(selector)) : [];
      const base = !withGeneric ? "" : excluded.size ? hideRules(generic.filter(selector => !excluded.has(selector))) : genericCss;
      const css = [base, hideRules(specific)].filter(Boolean).join("\n");
      if (excluded.size) {
        cache.set(key, css);
        if (cache.size > COSMETIC_CACHE_SIZE) cache.delete(cache.keys().next().value);
      }
      return css;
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

export function createBlocker({ hosts = new Set(), exceptions = new Set(), hostTypes = new Map(), exceptionTypes = new Map(), cosmetic = emptyCosmetic(), trackerHosts = new Set(), popups = { blocks: [], allows: [] } } = {}, matcher = null) {
  const cosmeticFilter = createCosmeticFilter(cosmetic);
  // Blocked unless an exception on the host or a parent covers this request type.
  const listed = (candidates, bit) =>
    candidates.some(host => hosts.has(host) && (bit ? covers(hostTypes, host, bit) : !hostTypes.has(host)))
    && !candidates.some(host => exceptions.has(host) && (bit ? covers(exceptionTypes, host, bit) : !exceptionTypes.has(host)));
  return {
    size: hosts.size,
    // Rules with the $popup option: they decide on new tabs and windows only, never on subresources.
    popupMatcher: createPopupMatcher(popups, { siteOf }),
    popupSize: popups.blocks.length,
    // True when a URL is on a listed ad network host (used to close pop-ups that redirect to one).
    // A pop-up redirect loads as a frame, so only rules that cover frames count.
    // `trackers: false` leaves out hosts from the tracker lists: click counters and affiliate links there
    // (branch.io, linksynergy.com) also sit between ordinary links and the shop or app they lead to.
    isAdUrl(url, { trackers = true } = {}) {
      let host;
      try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
      const candidates = suffixes(host);
      if (!trackers && candidates.some(item => trackerHosts.has(item))) return false;
      return listed(candidates, TYPE_BITS.subFrame);
    },
    // false while only the rules for whole hosts are in use.
    full: Boolean(matcher),
    cosmeticSize: cosmeticFilter.size,
    cosmeticCacheSize: () => cosmeticFilter.cacheSize,
    // With the page's address, the lists' wishes for that page count too: on some sites the general hiding
    // rules give the ad blocker away or hide the content.
    cosmeticCss: (hostname, pageUrl = null) => cosmeticFilter.cssFor(hostname, pageUrl ? matcher?.hidingFor(pageUrl) : undefined),
    // "ads" or "trackers" as the category of a request to block, otherwise null. Uses the full engine when
    // there is one, and until then the rules for whole hosts.
    judge(request) {
      return matcher ? matcher.judge(request) : { category: this.categoryFor(request), excepted: false };
    },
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
      // An unknown type has no bit, so only rules for every type can touch it.
      return listed(suffixes(host), TYPE_BITS[resourceType] ?? 0);
    }
  };
}

// Everything the browser takes from the lists besides the blocking engine, as plain data that can be saved.
//   lists: [{ text, trackers }]
export function combineLists(lists) {
  const combined = { hosts: new Set(), exceptions: new Set(), hostTypes: new Map(), exceptionTypes: new Map(), cosmetic: emptyCosmetic(), trackerHosts: new Set(), popups: { blocks: [], allows: [] } };
  for (const { text, trackers = false } of lists) {
    const parsed = parseFilterList(text);
    for (const host of parsed.hosts) {
      addRule(combined.hosts, combined.hostTypes, host, parsed.hostTypes.get(host) ?? ALL_TYPES);
      if (trackers) combined.trackerHosts.add(host);
    }
    for (const host of parsed.exceptions) addRule(combined.exceptions, combined.exceptionTypes, host, parsed.exceptionTypes.get(host) ?? ALL_TYPES);
    mergeCosmetic(combined.cosmetic, parsed.cosmetic);
    combined.popups.blocks.push(...parsed.popups.blocks);
    combined.popups.allows.push(...parsed.popups.allows);
  }
  return combined;
}

// Downloads and caches the filter lists; builds a blocker from whatever is cached. Each list
// comes from its newest copy: the downloaded one, or the starter one packed with Squelch (`bundled`), which
// protects a new PC from its first page.
export function createFilterListStore({ directory, bundled = null, fetchImpl = fetch, now = Date.now, lists = FILTER_LISTS }) {
  const file = name => join(directory, `${name}.txt`);
  const folders = bundled ? [directory, bundled] : [directory];
  // uBlock's lists are split into several files; "ublock-filters+filters-2026.txt" is a part of "ublock-filters".
  const partName = (list, part) => `${list.name}+${part.replace(/\.txt$/u, "")}`;

  const read = async name => {
    const copies = await Promise.all(folders.map(folder => join(folder, `${name}.txt`))
      .map(async path => ({ path, at: await stat(path).then(info => info.mtimeMs, () => -1) })));
    return readFile(copies.reduce((newest, copy) => (copy.at > newest.at ? copy : newest)).path, "utf8");
  };

  // What there is to download, per list, so one list that keeps failing is retried alone: a list that is old
  // comes with all its parts, a list that is fresh only gets the parts nobody has yet.
  async function dueDownloads() {
    const due = await Promise.all(lists.map(async list => {
      const at = await stat(file(list.name)).then(info => info.mtimeMs, () => 0);
      if (now() - at > REFRESH_MS) return { list };
      const parts = includedFiles(await read(list.name).catch(() => ""));
      const missing = (await Promise.all(parts.map(part => read(partName(list, part)).then(() => null, () => part)))).filter(Boolean);
      return missing.length ? { list, parts: missing } : null;
    }));
    return due.filter(Boolean);
  }

  // The saved copy is only replaced by a complete new one; anything else leaves it alone.
  // Returns the new text, or null when the server is out of reach or sent something else.
  async function save(url, name, isValid) {
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) return null;
      const text = await response.text();
      if (!isValid(text)) return null;
      const temporary = `${file(name)}.tmp`;
      await writeFile(temporary, text);
      await rename(temporary, file(name));
      return text;
    } catch {
      return null;
    }
  }

  // Parts that a list has stopped naming would stay in the folder for good.
  async function removeOldParts(list, parts) {
    const named = new Set(parts.map(part => `${partName(list, part)}.txt`));
    const old = (await readdir(directory).catch(() => [])).filter(name => name.startsWith(`${list.name}+`) && name.endsWith(".txt") && !named.has(name));
    await Promise.all(old.map(name => rm(join(directory, name), { force: true }).catch(() => {})));
  }

  async function download({ list, parts }) {
    let main = null;
    if (!parts) {
      // A list with a heading but no rules (a cut-off or emptied file) is no better than no answer.
      main = await save(list.url, list.name, text => looksLikeFilterList(text) && hasRules(text));
      if (main === null) return false;
    }
    const saved = await Promise.all((parts ?? includedFiles(main)).map(async part => {
      const name = partName(list, part);
      // uBlock adds next year's file in December, with a heading and no rules yet. That is a complete answer,
      // unless the copy we have does have rules: then it is a cut-off one.
      const mayBeEmpty = !hasRules(await read(name).catch(() => ""));
      return save(new URL(part, list.url).href, name, text => looksLikeListPart(text) || (mayBeEmpty && looksLikeFilterList(text)));
    }));
    if (main !== null) await removeOldParts(list, includedFiles(main));
    return main !== null || saved.some(text => text !== null);
  }

  return {
    // The simple rules, from the lists' main files only: quick, because it runs on the browser's own thread.
    async load() {
      const texts = await this.texts({ parts: false });
      return texts.length ? createBlocker(combineLists(texts)) : null;
    },
    // The lists as the blocking engine gets them: whole, with the parts for other browsers left out.
    async texts({ parts: withParts = true } = {}) {
      const found = await Promise.all(lists.map(async list => {
        const main = await read(list.name).catch(() => null);
        if (main === null) return null;
        const parts = new Map(!withParts ? [] : await Promise.all(includedFiles(main).map(async part => [part, applyConditions(await read(partName(list, part)).catch(() => ""))])));
        return { name: list.name, text: expandIncludes(applyConditions(main), parts), trackers: TRACKER_LISTS.has(list.name) };
      }));
      return found.filter(Boolean);
    },
    // Changes whenever a file behind texts() does; null while there is no list at all. Reads no contents.
    async sourceKey() {
      const files = (await Promise.all(folders.map(async (folder, index) => {
        const names = (await readdir(folder).catch(() => [])).filter(name => name.endsWith(".txt") && lists.some(list => name === `${list.name}.txt` || name.startsWith(`${list.name}+`)));
        return Promise.all(names.sort().map(name => stat(join(folder, name)).then(info => `${index}/${name}:${info.size}:${info.mtimeMs}`, () => "")));
      }))).flat();
      return files.length ? createHash("sha256").update(files.join("\n")).digest("hex").slice(0, 24) : null;
    },
    async needsUpdate() {
      return (await dueDownloads()).length > 0;
    },
    // Lists and parts of lists that are nowhere to be found.
    async missing() {
      const names = await Promise.all(lists.map(async list => {
        const main = await read(list.name).catch(() => null);
        if (main === null) return [list.name];
        return Promise.all(includedFiles(main).map(part => read(partName(list, part)).then(() => null, () => partName(list, part))));
      }));
      return names.flat().filter(Boolean);
    },
    // Downloads the lists that are due (all of them with `force`), side by side so a slow one doesn't
    // delay the rest. Returns true when at least one was refreshed.
    async update({ force = false } = {}) {
      const due = force ? lists.map(list => ({ list })) : await dueDownloads();
      if (!due.length) return false;
      await mkdir(directory, { recursive: true });
      return (await Promise.all(due.map(download))).some(Boolean);
    }
  };
}
