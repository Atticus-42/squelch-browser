// Where each long video was left ("Resume where you stopped" and the new tab's Continue watching row).
// One entry per page address (hash removed, query kept: episodes often live in the query). Kept on this
// PC only, never for Private windows (main refuses those), and never for YouTube, which remembers itself.
import { readFileSync } from "node:fs";

import { atomicWriteJsonSync } from "./atomic-write.mjs";

export const WATCH_MIN_DURATION = 600; // seconds: shorter clips and ads are never remembered
export const WATCH_MIN_POSITION = 30; // seconds: not worth resuming before this
export const WATCH_FINISHED_TAIL = 120; // seconds: this close to the end counts as finished
export const WATCH_MAX_ENTRIES = 200;
export const WATCH_EXPIRY_MS = 60 * 24 * 60 * 60 * 1000;
const WRITE_DELAY_MS = 5000;

const isYouTube = host => /(^|\.)youtube\.com$|^youtu\.be$/u.test(host);

// The page address a position is filed under, or null when this page is not remembered.
export function progressKey(input) {
  let url;
  try { url = new URL(String(input)); } catch { return null; }
  if (!/^https?:$/u.test(url.protocol) || isYouTube(url.hostname)) return null;
  url.hash = "";
  return url.href;
}

function cleanEntry(item) {
  if (!item || typeof item !== "object") return null;
  const key = progressKey(item.url);
  const { position, duration, updatedAt } = item;
  if (!key || ![position, duration, updatedAt].every(Number.isFinite) || duration < WATCH_MIN_DURATION || position < 0) return null;
  return { url: key, title: typeof item.title === "string" ? item.title.slice(0, 160) : "", position, duration, updatedAt };
}

export function createWatchProgress({ filePath, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let entries = new Map();
  let revision = 0;
  let dirty = false;
  let timer = null;
  try {
    const saved = JSON.parse(readFileSync(filePath, "utf8"));
    for (const item of Array.isArray(saved?.entries) ? saved.entries : []) {
      const entry = cleanEntry(item);
      if (entry) entries.set(entry.url, entry);
    }
  } catch { /* nothing saved yet, or the file is damaged: start empty (the next write replaces it) */ }

  const expire = () => {
    const limit = now() - WATCH_EXPIRY_MS;
    for (const [key, entry] of entries) if (entry.updatedAt < limit) entries.delete(key);
  };
  const flush = () => {
    if (timer !== null) { clearTimer(timer); timer = null; }
    if (!dirty || !filePath) return;
    dirty = false;
    try {
      expire();
      atomicWriteJsonSync(filePath, { entries: [...entries.values()] });
    } catch { /* best effort */ }
  };
  // A playing video reports every 10 s: the write is delayed so many reports make one disk write.
  const changed = () => {
    revision++;
    dirty = true;
    if (timer !== null || !filePath) return;
    timer = setTimer(() => { timer = null; flush(); }, WRITE_DELAY_MS);
    timer?.unref?.();
  };
  const fresh = entry => entry && entry.updatedAt >= now() - WATCH_EXPIRY_MS;

  return {
    record({ url, title, position, duration }) {
      const key = progressKey(url);
      if (!key || !Number.isFinite(position) || !Number.isFinite(duration) || duration < WATCH_MIN_DURATION) return "ignored";
      if (position >= duration - WATCH_FINISHED_TAIL) {
        if (!entries.delete(key)) return "ignored";
        changed();
        return "removed";
      }
      if (position < WATCH_MIN_POSITION) return "ignored";
      entries.delete(key); // re-inserted last, so insertion order is oldest first
      entries.set(key, { url: key, title: typeof title === "string" ? title.slice(0, 160) : "", position, duration, updatedAt: now() });
      expire();
      while (entries.size > WATCH_MAX_ENTRIES) entries.delete(entries.keys().next().value);
      changed();
      return "saved";
    },
    get(url) {
      const entry = entries.get(progressKey(url));
      return fresh(entry) ? { ...entry } : null;
    },
    recent: limit => [...entries.values()].filter(fresh).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit).map(entry => ({ ...entry })),
    list: () => [...entries.values()].filter(fresh).map(entry => ({ ...entry })),
    remove(url) {
      if (!entries.delete(progressKey(url))) return false;
      changed();
      return true;
    },
    clear() {
      entries = new Map();
      changed();
    },
    revision: () => revision,
    flush
  };
}
