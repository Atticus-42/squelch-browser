import { randomUUID } from "node:crypto";

function safeUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value);
    if (!new Set(["http:", "https:"]).has(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function isBookmarked(bookmarks, url) {
  const safe = safeUrl(url);
  return Boolean(safe && Array.isArray(bookmarks) && bookmarks.some(bookmark => bookmark?.url === safe));
}

export function toggleBookmark(bookmarks, url, title, { uuid = randomUUID, now = Date.now } = {}) {
  const safe = safeUrl(url);
  if (!safe) throw new TypeError("Only a credential-free HTTP or HTTPS URL can be bookmarked");
  const current = Array.isArray(bookmarks) ? bookmarks : [];
  const existing = current.findIndex(bookmark => bookmark?.url === safe);
  if (existing >= 0) return { bookmarks: current.filter((_bookmark, index) => index !== existing), saved: false };
  const cleanTitle = typeof title === "string" && title.trim() ? title.trim().slice(0, 160) : new URL(safe).hostname;
  return {
    bookmarks: [...current, { id: uuid(), title: cleanTitle, url: safe, createdAt: now() }],
    saved: true
  };
}

const MAX_BOOKMARKS = 20_000;
const MAX_DEPTH = 8;

// Folders are stored as a path on each bookmark ("Work/Docs"); "" is the bookmarks bar itself.
export function normalizeFolder(value) {
  if (typeof value !== "string") return "";
  return value.split("/").map(part => part.replace(/\s+/gu, " ").trim().slice(0, 60)).filter(Boolean).slice(0, MAX_DEPTH).join("/");
}

// A folder name taken from another browser may itself contain "/", which would read as nesting.
export function folderPart(name) {
  return String(name ?? "").replaceAll("/", "-").replace(/\s+/gu, " ").trim().slice(0, 60);
}

function cleanTitle(title, url) {
  return typeof title === "string" && title.trim() ? title.trim().slice(0, 160) : new URL(url).hostname;
}

export function cleanBookmark(entry, { uuid = randomUUID, now = Date.now } = {}) {
  const url = safeUrl(entry?.url);
  if (!url) return null;
  return {
    id: typeof entry.id === "string" && entry.id ? entry.id : uuid(),
    title: cleanTitle(entry.title, url),
    url,
    ...(normalizeFolder(entry.folder) ? { folder: normalizeFolder(entry.folder) } : {}),
    createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : now()
  };
}

const inFolder = (bookmark, folder) => {
  const path = bookmark.folder ?? "";
  return path === folder || path.startsWith(`${folder}/`);
};

export function listFolders(bookmarks) {
  const folders = new Set();
  for (const bookmark of bookmarks ?? []) {
    const parts = (bookmark.folder ?? "").split("/").filter(Boolean);
    for (let depth = 1; depth <= parts.length; depth++) folders.add(parts.slice(0, depth).join("/"));
  }
  return [...folders].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

// What the bookmarks bar shows: loose bookmarks and top-level folders, in saved order.
export function barEntries(bookmarks) {
  const entries = [];
  const seen = new Set();
  for (const bookmark of bookmarks ?? []) {
    const top = (bookmark.folder ?? "").split("/")[0];
    if (!top) entries.push({ type: "bookmark", ...bookmark });
    else if (!seen.has(top)) {
      seen.add(top);
      entries.push({ type: "folder", folder: top, title: top });
    }
  }
  return entries;
}

// Nested menu description for a folder: its subfolders, then its own bookmarks.
export function folderTree(bookmarks, folder) {
  const base = normalizeFolder(folder);
  const children = new Map();
  const items = [];
  for (const bookmark of bookmarks ?? []) {
    const path = bookmark.folder ?? "";
    if (path === base) items.push(bookmark);
    else if (inFolder(bookmark, base) || (!base && path)) {
      const rest = base ? path.slice(base.length + 1) : path;
      const name = rest.split("/")[0];
      if (!children.has(name)) children.set(name, base ? `${base}/${name}` : name);
    }
  }
  return {
    folder: base,
    folders: [...children.entries()].map(([name, path]) => ({ name, path })),
    bookmarks: items
  };
}

export function updateBookmark(bookmarks, id, changes) {
  let found = false;
  const next = bookmarks.map(bookmark => {
    if (bookmark.id !== id) return bookmark;
    found = true;
    const url = changes.url === undefined ? bookmark.url : safeUrl(changes.url);
    if (!url) throw new TypeError("Only a credential-free HTTP or HTTPS URL can be bookmarked");
    const folder = changes.folder === undefined ? bookmark.folder ?? "" : normalizeFolder(changes.folder);
    const { folder: _old, ...rest } = bookmark;
    return {
      ...rest,
      url,
      title: changes.title === undefined ? bookmark.title : cleanTitle(changes.title, url),
      ...(folder ? { folder } : {})
    };
  });
  if (!found) throw new RangeError("That bookmark no longer exists");
  return next;
}

export function removeBookmarks(bookmarks, ids) {
  const drop = new Set(ids);
  return bookmarks.filter(bookmark => !drop.has(bookmark.id));
}

export function moveBookmarks(bookmarks, ids, folder) {
  const move = new Set(ids);
  const target = normalizeFolder(folder);
  return bookmarks.map(bookmark => {
    if (!move.has(bookmark.id)) return bookmark;
    const { folder: _old, ...rest } = bookmark;
    return target ? { ...rest, folder: target } : rest;
  });
}

// Moves one bookmark to sit just before another (or to the end), for drag-and-drop ordering.
export function reorderBookmark(bookmarks, id, beforeId = null) {
  const moving = bookmarks.find(bookmark => bookmark.id === id);
  if (!moving || id === beforeId) return bookmarks;
  const rest = bookmarks.filter(bookmark => bookmark.id !== id);
  const at = beforeId ? rest.findIndex(bookmark => bookmark.id === beforeId) : -1;
  if (at < 0) return [...rest, moving];
  return [...rest.slice(0, at), moving, ...rest.slice(at)];
}

export function renameFolder(bookmarks, from, to) {
  const source = normalizeFolder(from);
  const target = normalizeFolder(to);
  if (!source) throw new RangeError("The bookmarks bar can't be renamed");
  if (!target) throw new RangeError("Give the folder a name");
  if (target === source || target.startsWith(`${source}/`)) return bookmarks;
  return bookmarks.map(bookmark => (inFolder(bookmark, source)
    ? { ...bookmark, folder: normalizeFolder(target + (bookmark.folder ?? "").slice(source.length)) }
    : bookmark));
}

export function deleteFolder(bookmarks, folder) {
  const target = normalizeFolder(folder);
  if (!target) throw new RangeError("The bookmarks bar can't be deleted");
  return bookmarks.filter(bookmark => !inFolder(bookmark, target));
}

// Same page saved more than once: ignores "www.", a trailing slash, and the #fragment.
export function duplicateKey(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.replace(/^www\./u, "")}${parsed.pathname.replace(/\/+$/u, "")}${parsed.search}`.toLowerCase();
  } catch {
    return url;
  }
}

export function findDuplicates(bookmarks) {
  const groups = new Map();
  for (const bookmark of bookmarks ?? []) {
    const key = duplicateKey(bookmark.url);
    groups.set(key, [...(groups.get(key) ?? []), bookmark]);
  }
  return [...groups.values()].filter(group => group.length > 1);
}

// Adds imported bookmarks. Pages already saved are skipped; if Squelch already has bookmarks,
// the import goes into its own folder instead of mixing into the bar.
export function mergeBookmarks(existing, incoming, { folder = "", uuid = randomUUID, now = Date.now } = {}) {
  const current = Array.isArray(existing) ? existing : [];
  const known = new Set(current.map(bookmark => duplicateKey(bookmark.url)));
  const prefix = current.length ? normalizeFolder(folder) : "";
  const added = [];
  let skipped = 0;
  for (const entry of incoming ?? []) {
    const clean = cleanBookmark({ ...entry, id: undefined, folder: [prefix, entry?.folder ?? ""].filter(Boolean).join("/") }, { uuid, now });
    if (!clean) {
      skipped++;
      continue;
    }
    const key = duplicateKey(clean.url);
    if (known.has(key)) {
      skipped++;
      continue;
    }
    known.add(key);
    added.push(clean);
  }
  const room = Math.max(0, MAX_BOOKMARKS - current.length);
  return { bookmarks: [...current, ...added.slice(0, room)], added: Math.min(added.length, room), skipped: skipped + Math.max(0, added.length - room) };
}

// "@bookmarks recipes" or "* recipes" in the address bar searches bookmarks only (like Chrome).
export function bookmarkQuery(input) {
  const match = /^\s*(?:@bookmarks?\b|\*)\s*(.*)$/iu.exec(String(input ?? ""));
  return match ? { only: true, query: match[1].trim() } : { only: false, query: String(input ?? "").trim() };
}

// Bookmarks whose title, address or folder contain every typed word; title matches rank first.
export function searchBookmarks(bookmarks, query, limit = 8) {
  const words = String(query ?? "").toLowerCase().split(/\s+/u).filter(Boolean).slice(0, 8);
  const list = Array.isArray(bookmarks) ? bookmarks : [];
  if (!words.length) return list.slice(-limit).reverse().map(bookmark => ({ ...bookmark, score: 0 }));
  const scored = [];
  for (const bookmark of list) {
    const title = String(bookmark.title ?? "").toLowerCase();
    const url = String(bookmark.url ?? "").toLowerCase().replace(/^https?:\/\/(www\.)?/u, "");
    const folder = String(bookmark.folder ?? "").toLowerCase();
    if (!words.every(word => title.includes(word) || url.includes(word) || folder.includes(word))) continue;
    let score = 0;
    for (const word of words) {
      if (title.startsWith(word) || title.includes(` ${word}`)) score += 5;
      else if (title.includes(word)) score += 3;
      if (url.startsWith(word)) score += 3;
      else if (url.includes(word)) score += 1;
      if (folder.includes(word)) score += 1;
    }
    scored.push({ ...bookmark, score });
  }
  return scored.sort((a, b) => b.score - a.score || String(a.title).localeCompare(String(b.title))).slice(0, limit);
}
