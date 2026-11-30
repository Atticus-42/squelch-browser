import { copyFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { folderPart } from "./bookmarks.mjs";
import { nearestZoom } from "./tabs.mjs";

// Chromium-based browsers keep bookmarks and history in the same files, so one reader covers them all.
export const CHROMIUM_BROWSERS = Object.freeze([
  { id: "chrome", name: "Google Chrome", base: "local", path: ["Google", "Chrome", "User Data"] },
  { id: "edge", name: "Microsoft Edge", base: "local", path: ["Microsoft", "Edge", "User Data"] },
  { id: "brave", name: "Brave", base: "local", path: ["BraveSoftware", "Brave-Browser", "User Data"] },
  { id: "vivaldi", name: "Vivaldi", base: "local", path: ["Vivaldi", "User Data"] },
  { id: "chromium", name: "Chromium", base: "local", path: ["Chromium", "User Data"] },
  { id: "opera", name: "Opera", base: "roaming", path: ["Opera Software", "Opera Stable"], single: true },
  { id: "opera-gx", name: "Opera GX", base: "roaming", path: ["Opera Software", "Opera GX Stable"], single: true }
]);

// Chrome stores times as microseconds since 1601-01-01.
const WINDOWS_EPOCH_OFFSET_MS = 11_644_473_600_000;
export function chromeTimeToMs(value) {
  const micros = Number(value);
  if (!Number.isFinite(micros) || micros <= 0) return 0;
  return Math.max(0, Math.round(micros / 1000 - WINDOWS_EPOCH_OFFSET_MS));
}

function webHref(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

// Every profile (Default, Profile 1, ...) of every installed Chromium browser that has bookmarks or history.
export async function findBrowserProfiles({ localAppData, roamingAppData, exists = existsSync, read = path => readFile(path, "utf8") }) {
  const found = [];
  for (const browser of CHROMIUM_BROWSERS) {
    const root = browser.base === "roaming" ? roamingAppData : localAppData;
    if (!root) continue;
    const userData = join(root, ...browser.path);
    if (!exists(userData)) continue;
    if (browser.single) {
      if (exists(join(userData, "Bookmarks")) || exists(join(userData, "History"))) {
        found.push({ key: `${browser.id}:`, browser: browser.name, profile: "", label: browser.name, dir: userData });
      }
      continue;
    }
    let names = {};
    try {
      names = JSON.parse(await read(join(userData, "Local State")))?.profile?.info_cache ?? {};
    } catch {
      names = {};
    }
    const dirs = new Set(["Default", ...Object.keys(names)]);
    for (const profileDir of dirs) {
      const dir = join(userData, profileDir);
      if (!exists(join(dir, "Bookmarks")) && !exists(join(dir, "History"))) continue;
      const name = typeof names[profileDir]?.name === "string" && names[profileDir].name ? names[profileDir].name : profileDir;
      found.push({ key: `${browser.id}:${profileDir}`, browser: browser.name, profile: name, label: dirs.size > 1 ? `${browser.name} — ${name}` : browser.name, dir });
    }
  }
  return found;
}

// Flattens Chrome's "Bookmarks" JSON into { title, url, folder, createdAt } with folder paths.
export function bookmarksFromChromium(data) {
  const roots = data?.roots ?? {};
  const out = [];
  const walk = (node, folder) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "url") {
      const url = webHref(node.url);
      if (url) out.push({ title: String(node.name ?? ""), url, folder, createdAt: chromeTimeToMs(node.date_added) || undefined });
      return;
    }
    for (const child of Array.isArray(node.children) ? node.children : []) {
      walk(child, child.type === "folder" ? [folder, folderPart(child.name)].filter(Boolean).join("/") : folder);
    }
  };
  walk(roots.bookmark_bar, "");
  walk(roots.other, "Other bookmarks");
  walk(roots.synced, "Mobile bookmarks");
  return out;
}

const decodeEntities = text => String(text)
  .replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, "\"").replace(/&#39;/gu, "'")
  .replace(/&#(\d+);/gu, (_match, code) => String.fromCodePoint(Number(code)))
  .replace(/&amp;/gu, "&");
const encodeEntities = text => String(text).replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");

// Reads the "bookmarks.html" format every browser exports (Chrome, Edge, Firefox, Safari).
// The bookmarks-toolbar folder maps onto Squelch's bar; loose top-level links go to "Other bookmarks".
export function parseBookmarksHtml(html) {
  const out = [];
  const stack = [];
  let pendingFolder = null;
  const tokens = String(html).matchAll(/<(\/?)(dl|h3|a)\b([^>]*)>([^<]*)/giu);
  for (const [, closing, rawTag, attributes, text] of tokens) {
    const tag = rawTag.toLowerCase();
    if (tag === "h3" && !closing) {
      const toolbar = /PERSONAL_TOOLBAR_FOLDER\s*=\s*"true"/iu.test(attributes);
      pendingFolder = { name: folderPart(decodeEntities(text)), toolbar };
    } else if (tag === "dl" && !closing) {
      if (pendingFolder) {
        const parent = stack.at(-1)?.path ?? null;
        const path = pendingFolder.toolbar && stack.length <= 1 ? "" : [parent ?? "", pendingFolder.name].filter(Boolean).join("/");
        stack.push({ path });
        pendingFolder = null;
      } else {
        stack.push({ path: null });
      }
    } else if (tag === "dl" && closing) {
      stack.pop();
    } else if (tag === "a" && !closing) {
      const href = /\bHREF\s*=\s*"([^"]*)"/iu.exec(attributes)?.[1];
      const url = href && webHref(decodeEntities(href));
      if (!url) continue;
      const added = Number(/\bADD_DATE\s*=\s*"(\d+)"/iu.exec(attributes)?.[1]);
      const path = stack.at(-1)?.path;
      out.push({
        title: decodeEntities(text).trim(),
        url,
        folder: path ?? "Other bookmarks",
        createdAt: Number.isFinite(added) && added > 0 ? added * 1000 : undefined
      });
    }
  }
  return out;
}

// Writes bookmarks in the same format, so any browser can import them.
export function exportBookmarksHtml(bookmarks, { now = Date.now } = {}) {
  // Folders sit where their first bookmark was, so the bar keeps its order after a round trip.
  const root = { folders: new Map(), children: [] };
  for (const bookmark of bookmarks ?? []) {
    let node = root;
    for (const part of (bookmark.folder ?? "").split("/").filter(Boolean)) {
      if (!node.folders.has(part)) {
        const child = { folders: new Map(), children: [] };
        node.folders.set(part, child);
        node.children.push({ name: part, folder: child });
      }
      node = node.folders.get(part);
    }
    node.children.push({ bookmark });
  }
  const stamp = Math.floor(now() / 1000);
  const lines = [];
  const write = (node, depth) => {
    const pad = "    ".repeat(depth);
    lines.push(`${pad}<DL><p>`);
    for (const child of node.children) {
      if (child.folder) {
        lines.push(`${pad}    <DT><H3 ADD_DATE="${stamp}">${encodeEntities(child.name)}</H3>`);
        write(child.folder, depth + 1);
        continue;
      }
      const item = child.bookmark;
      const added = Math.floor((item.createdAt ?? now()) / 1000);
      lines.push(`${pad}    <DT><A HREF="${encodeEntities(item.url)}" ADD_DATE="${added}">${encodeEntities(item.title)}</A>`);
    }
    lines.push(`${pad}</DL><p>`);
  };
  lines.push("<!DOCTYPE NETSCAPE-Bookmark-file-1>", "<!-- This is an automatically generated file. -->",
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">', "<TITLE>Bookmarks</TITLE>", "<H1>Bookmarks</H1>",
    "<DL><p>", `    <DT><H3 ADD_DATE="${stamp}" PERSONAL_TOOLBAR_FOLDER="true">Bookmarks bar</H3>`);
  write(root, 1);
  lines.push("</DL><p>", "");
  return lines.join("\n");
}

// Reads the most recent history from a profile's "History" database. The browser keeps it
// locked while running, so a copy is read instead.
export async function historyFromChromium(profileDir, { DatabaseSync, tempDir, limit = 2000 }) {
  const source = join(profileDir, "History");
  const copy = join(tempDir, `fox-import-${randomUUID()}.sqlite`);
  try {
    await copyFile(source, copy);
  } catch (error) {
    if (error?.code === "EBUSY" || error?.code === "EPERM") throw new Error("Close the other browser, then try again: its history is in use.");
    throw error;
  }
  const db = new DatabaseSync(copy, { readOnly: true });
  try {
    const statement = db.prepare(
      "SELECT url, title, visit_count, last_visit_time FROM urls WHERE hidden = 0 AND visit_count > 0 ORDER BY last_visit_time DESC LIMIT ?"
    );
    // Chrome's timestamps are bigger than a JavaScript number holds exactly.
    statement.setReadBigInts(true);
    const rows = statement.all(limit);
    return rows.map(row => ({
      url: webHref(row.url),
      title: String(row.title ?? ""),
      visits: Math.max(1, Number(row.visit_count) || 1),
      lastVisit: chromeTimeToMs(row.last_visit_time)
    })).filter(row => row.url);
  } finally {
    db.close();
    await rm(copy, { force: true }).catch(() => {});
  }
}

export async function bookmarksFromProfile(profileDir) {
  try {
    return bookmarksFromChromium(JSON.parse(await readFile(join(profileDir, "Bookmarks"), "utf8")));
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

// Chromium stores zoom as a level: factor = 1.2 ** level. Returns Squelch's nearest zoom step, or null.
export function zoomFromChromiumLevel(level) {
  const value = Number(level);
  if (level === null || level === undefined || level === "" || !Number.isFinite(value) || Math.abs(value) > 20) return null;
  return nearestZoom(1.2 ** value);
}

// The preferences Squelch has an equivalent for. `partition.default_zoom_level` maps a partition hash to a level; the first is used.
// (Chrome's accept-languages are left out: Squelch has no matching setting.)
export function preferencesFromChromium(data) {
  const raw = data?.partition?.default_zoom_level;
  const level = raw && typeof raw === "object" ? Object.values(raw)[0] : raw;
  const defaultZoom = zoomFromChromiumLevel(level);
  return defaultZoom === null ? {} : { defaultZoom };
}

// Reads the profile's "Preferences" file. The browser may be running, so a locked file is read from a copy.
export async function preferencesFromProfile(profileDir, { tempDir } = {}) {
  const source = join(profileDir, "Preferences");
  let text;
  try {
    text = await readFile(source, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return {};
    if (!tempDir || (error?.code !== "EBUSY" && error?.code !== "EPERM" && error?.code !== "EACCES")) throw error;
    const copy = join(tempDir, `fox-import-${randomUUID()}.json`);
    try {
      await copyFile(source, copy);
      text = await readFile(copy, "utf8");
    } catch {
      throw new Error("Close the other browser, then try again: its preferences are in use.");
    } finally {
      await rm(copy, { force: true }).catch(() => {});
    }
  }
  try {
    return preferencesFromChromium(JSON.parse(text));
  } catch {
    return {};
  }
}
