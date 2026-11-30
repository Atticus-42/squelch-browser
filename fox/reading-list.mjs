// The reading list ("read later"): pages saved to read, marked read once opened from the list.
import { randomUUID } from "node:crypto";

export const MAX_READING_LIST = 500;

const webUrl = value => {
  try {
    const url = new URL(String(value ?? ""));
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
};

export function cleanReadingList(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).map(item => {
    const url = webUrl(item?.url);
    if (!url || seen.has(url)) return null;
    seen.add(url);
    return {
      id: typeof item.id === "string" && item.id ? item.id.slice(0, 64) : randomUUID(),
      url,
      title: String(item.title ?? "").slice(0, 200) || new URL(url).hostname,
      addedAt: Number.isFinite(item.addedAt) ? item.addedAt : 0,
      read: item.read === true
    };
  }).filter(Boolean).slice(0, MAX_READING_LIST);
}

// Adds a page (moving it back to unread and to the top if it's already there).
export function addToReadingList(list, { url, title }, { now = Date.now, uuid = randomUUID } = {}) {
  const clean = webUrl(url);
  if (!clean) return { list: cleanReadingList(list), added: false };
  const rest = cleanReadingList(list).filter(item => item.url !== clean);
  const existing = cleanReadingList(list).find(item => item.url === clean);
  const item = { id: existing?.id ?? uuid(), url: clean, title: String(title ?? "").slice(0, 200) || new URL(clean).hostname, addedAt: now(), read: false };
  return { list: [item, ...rest].slice(0, MAX_READING_LIST), added: !existing || existing.read };
}

export function markRead(list, id, read = true) {
  return cleanReadingList(list).map(item => (item.id === id ? { ...item, read } : item));
}

export function removeFromReadingList(list, id) {
  return cleanReadingList(list).filter(item => item.id !== id);
}

export function clearRead(list) {
  return cleanReadingList(list).filter(item => !item.read);
}

export const unread = list => cleanReadingList(list).filter(item => !item.read);
