import * as nodeFs from "node:fs";

import { atomicWriteJson, atomicWriteJsonSync } from "./atomic-write.mjs";

import { normalizeNavigationUrl, SEARCH_URL } from "./url-policy.mjs";

const MAX_ENTRIES = 5000;
// Each page keeps its most recent visit times, so the history page can list visits by day.
const MAX_TIMES = 10;
const DAY = 24 * 60 * 60 * 1000;

function webUrl(value) {
  try {
    const url = normalizeNavigationUrl(value);
    return url && url.href === value ? url.href : null;
  } catch {
    return null;
  }
}

function cleanEntry(entry) {
  const url = webUrl(entry?.url);
  if (!url) return null;
  const lastVisit = Number.isFinite(entry.lastVisit) ? entry.lastVisit : 0;
  const times = (Array.isArray(entry.times) ? entry.times : [lastVisit])
    .filter(time => Number.isFinite(time) && time > 0).sort((a, b) => a - b).slice(-MAX_TIMES);
  return {
    url,
    title: typeof entry.title === "string" ? entry.title.slice(0, 160) : "",
    visits: Number.isInteger(entry.visits) && entry.visits > 0 ? Math.min(entry.visits, 1e6) : 1,
    lastVisit: times.at(-1) ?? lastVisit,
    times
  };
}

const matchesWords = (entry, words) => {
  const haystack = `${entry.url.replace(/^https?:\/\/(www\.)?/u, "")} ${entry.title}`.toLowerCase();
  return words.every(word => haystack.includes(word));
};
const wordsOf = query => String(query ?? "").toLowerCase().trim().split(/\s+/u).filter(Boolean).slice(0, 8);
const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./u, ""); } catch { return ""; } };

// Whether a page is on this site or one of its subdomains (www. makes no difference).
export function isOnSite(url, host) {
  const target = String(host ?? "").toLowerCase().replace(/^www\./u, "");
  const pageHost = hostOf(url);
  return Boolean(target) && (pageHost === target || pageHost.endsWith(`.${target}`));
}

// Frecency: frequent and recent sites rank first.
function score(entry, now) {
  const ageDays = Math.max(0, (now - entry.lastVisit) / DAY);
  const recency = ageDays < 1 ? 4 : ageDays < 7 ? 2 : ageDays < 30 ? 1 : 0.5;
  return Math.log2(1 + entry.visits) * recency;
}

// Browsing history kept in memory and saved debounced to a local JSON file. The debounced save is
// asynchronous so a large history never stalls the window; flush() writes at once, for quitting.
export function createHistoryStore({
  filePath, now = Date.now, delayMs = 1500, setTimer = setTimeout, clearTimer = clearTimeout,
  isSearchPage = url => url.startsWith(SEARCH_URL),
  log = message => console.error("[squelch]", message), fs = nodeFs
}) {
  if (typeof filePath !== "string" || !filePath) throw new TypeError("A history file path is required");
  const entries = new Map();
  let timer = null;
  let dirty = false;
  // The background write in progress, and a count of flushes so an older write can tell it lost.
  let writing = null;
  let flushes = 0;
  let ranked = null;
  let failureLogged = false;
  // Counts changes so callers that cache something built from history can tell it went stale.
  let revision = 0;

  try {
    const saved = JSON.parse(fs.readFileSync(filePath, "utf8"));
    for (const item of Array.isArray(saved?.entries) ? saved.entries : []) {
      const entry = cleanEntry(item);
      if (entry) entries.set(entry.url, entry);
    }
  } catch {
    // Missing or unreadable history starts empty.
  }

  const snapshot = () => ({ entries: [...entries.values()] });

  function failed(error) {
    if (failureLogged) return;
    failureLogged = true;
    log(`History could not be saved (${error?.code ?? error?.message}); will retry.`);
  }

  function flush() {
    if (timer) clearTimer(timer);
    timer = null;
    if (!dirty) return false;
    try {
      atomicWriteJsonSync(filePath, snapshot(), { fs });
      // Only now is the history safe on disk. A failed write stays dirty so the next flush retries.
      dirty = false;
      failureLogged = false;
      flushes++;
      // A background write may not finish before Squelch exits; don't leave its copy lying around.
      writing?.discard();
      return true;
    } catch (error) {
      failed(error);
      return false;
    }
  }

  function save() {
    timer = null;
    // One write at a time; the one running starts another if history changed meanwhile.
    if (writing || !dirty) return writing?.done;
    const startedAt = revision;
    const flushedAt = flushes;
    let temporary = null;
    const discard = () => {
      try { if (temporary) fs.rmSync(temporary, { force: true }); } catch { /* still open; removed when the write ends */ }
    };
    const guarded = {
      ...fs.promises,
      writeFile: (path, data, options) => fs.promises.writeFile(temporary = path, data, options),
      // Checked and renamed in one synchronous step, so a flush() cannot slip in between and then
      // be overwritten by this older copy.
      rename: async (from, to) => {
        if (flushes === flushedAt) fs.renameSync(from, to);
        else discard();
      }
    };
    const run = async () => {
      let saved = false;
      try {
        await atomicWriteJson(filePath, snapshot(), { fs: guarded });
        saved = true;
        failureLogged = false;
      } catch (error) {
        if (flushes === flushedAt) failed(error);
      }
      writing = null;
      if (saved && revision === startedAt) dirty = false;
      else if (dirty && revision !== startedAt && !timer) timer = setTimer(save, delayMs);
    };
    writing = { discard, done: null };
    const done = run();
    if (writing) writing.done = done;
    return done;
  }

  function changed() {
    revision++;
    dirty = true;
    if (timer) clearTimer(timer);
    timer = setTimer(save, delayMs);
  }

  function prune() {
    if (entries.size <= MAX_ENTRIES) return;
    const oldest = [...entries.values()].sort((a, b) => a.lastVisit - b.lastVisit).slice(0, entries.size - MAX_ENTRIES);
    for (const entry of oldest) entries.delete(entry.url);
  }

  return {
    revision: () => revision,
    record(url, title = "") {
      const clean = webUrl(url);
      if (!clean) return false;
      const existing = entries.get(clean);
      const at = now();
      entries.set(clean, {
        url: clean,
        title: String(title || existing?.title || "").slice(0, 160),
        visits: (existing?.visits ?? 0) + 1,
        lastVisit: at,
        times: [...(existing?.times ?? []), at].slice(-MAX_TIMES)
      });
      prune();
      changed();
      return true;
    },
    setTitle(url, title) {
      const entry = entries.get(webUrl(url));
      if (!entry || typeof title !== "string" || !title || entry.title === title) return false;
      entry.title = title.slice(0, 160);
      changed();
      return true;
    },
    // Sites whose address or title contain every typed word; search-result pages are left out.
    suggest(query, limit = 6) {
      const words = wordsOf(query);
      if (!words.length) return [];
      const at = now();
      return [...entries.values()]
        .filter(entry => !isSearchPage(entry.url))
        .filter(entry => matchesWords(entry, words))
        .map(entry => {
          const host = new URL(entry.url).hostname.replace(/^www\./u, "");
          const boost = host.startsWith(words[0]) ? 3 : 1;
          return { entry, rank: score(entry, at) * boost };
        })
        .sort((a, b) => b.rank - a.rank)
        .slice(0, limit)
        .map(({ entry }) => ({ url: entry.url, title: entry.title }));
    },
    recent(limit = 50) {
      // Ranking all of history is the slow part, so the order is kept until something changes.
      if (ranked?.revision !== revision) {
        const at = now();
        const order = [...entries.values()].map(entry => ({ entry, rank: score(entry, at) })).sort((a, b) => b.rank - a.rank);
        ranked = { revision, entries: order.map(item => item.entry) };
      }
      const list = [];
      for (const entry of ranked.entries) {
        if (list.length >= limit) break;
        // Asked each time: which pages count as searches changes with the search engine.
        if (!isSearchPage(entry.url)) list.push({ url: entry.url, title: entry.title });
      }
      return list;
    },
    size: () => entries.size,
    // Every page with its visits, for backups.
    exportEntries: () => [...entries.values()].map(entry => ({ ...entry, times: [...entry.times] })),
    // Visits newest first for the history page; `before` pages further back in time.
    timeline({ query = "", before = Infinity, limit = 200 } = {}) {
      const words = wordsOf(query);
      const visits = [];
      for (const entry of entries.values()) {
        if (words.length && !matchesWords(entry, words)) continue;
        for (const time of entry.times) if (time < before) visits.push({ url: entry.url, title: entry.title, time, host: hostOf(entry.url) });
      }
      visits.sort((a, b) => b.time - a.time);
      const page = visits.slice(0, Math.max(1, Math.min(limit, 1000)));
      return { visits: page, more: visits.length > page.length };
    },
    // Removes the pages completely, every visit included.
    removeUrls(urls) {
      let removed = 0;
      for (const url of Array.isArray(urls) ? urls : []) if (entries.delete(url)) removed++;
      if (removed) changed();
      return removed;
    },
    // Removes the visits made between `from` and `to`; pages with no visits left disappear.
    removeRange(from, to = Infinity) {
      let removed = 0;
      for (const [url, entry] of entries) {
        const kept = entry.times.filter(time => time < from || time > to);
        if (kept.length === entry.times.length && !(entry.lastVisit >= from && entry.lastVisit <= to)) continue;
        removed += entry.times.length - kept.length;
        if (!kept.length) entries.delete(url);
        else {
          entry.visits = Math.max(kept.length, entry.visits - (entry.times.length - kept.length));
          entry.times = kept;
          entry.lastVisit = kept.at(-1);
        }
      }
      if (removed) changed();
      return removed;
    },
    // Like Firefox's "Forget about this site": every page on the site and its subdomains.
    forgetSite(host) {
      let removed = 0;
      for (const url of [...entries.keys()]) {
        if (isOnSite(url, host)) {
          entries.delete(url);
          removed++;
        }
      }
      if (removed) changed();
      return removed;
    },
    // Merges history imported from another browser; visits add up and the latest visit wins.
    has: url => entries.has(url),
    // Sync: takes entries another PC already merged with ours (visits combined), so applying the
    // same entry twice changes nothing.
    mergeEntries(list) {
      let changedCount = 0;
      for (const item of Array.isArray(list) ? list : []) {
        const entry = cleanEntry(item);
        if (!entry || isSearchPage(entry.url)) continue;
        const existing = entries.get(entry.url);
        const times = [...new Set([...(existing?.times ?? []), ...entry.times])].sort((a, b) => a - b).slice(-MAX_TIMES);
        entries.set(entry.url, {
          url: entry.url,
          title: entry.title || existing?.title || "",
          visits: Math.max(existing?.visits ?? 0, entry.visits, times.length),
          lastVisit: Math.max(existing?.lastVisit ?? 0, entry.lastVisit),
          times
        });
        changedCount++;
      }
      if (changedCount) {
        prune();
        changed();
      }
      return changedCount;
    },
    importEntries(list) {
      let added = 0;
      for (const item of Array.isArray(list) ? list : []) {
        const entry = cleanEntry(item);
        if (!entry || isSearchPage(entry.url)) continue;
        const existing = entries.get(entry.url);
        if (!existing) added++;
        entries.set(entry.url, {
          url: entry.url,
          title: existing?.title || entry.title,
          visits: Math.min((existing?.visits ?? 0) + entry.visits, 1e6),
          lastVisit: Math.max(existing?.lastVisit ?? 0, entry.lastVisit),
          times: [...new Set([...(existing?.times ?? []), ...entry.times])].sort((a, b) => a - b).slice(-MAX_TIMES)
        });
      }
      prune();
      changed();
      return added;
    },
    clear() {
      entries.clear();
      changed();
      flush();
    },
    flush
  };
}
