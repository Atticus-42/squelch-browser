// Bookmarks manager window, the bookmarks bar's folder menus, link checking, and importing
// from other browsers or bookmarks files.
import { deleteFolder, findDuplicates, folderTree, listFolders, mergeBookmarks, moveBookmarks, removeBookmarks, renameFolder, reorderBookmark, updateBookmark } from "../bookmarks.mjs";
import { bookmarksFromProfile, exportBookmarksHtml, findBrowserProfiles, historyFromChromium, parseBookmarksHtml, preferencesFromProfile } from "../browser-import.mjs";
import { normalizeNavigationUrl } from "../url-policy.mjs";
import { BrowserWindow, Menu, app, dialog, ipcMain, nativeTheme, session } from "electron";
import { pageBackground } from "../appearance.mjs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { ctx } from "../app-context.mjs";

export let bookmarksWindow = null;

const linkStatus = new Map();

/* Bookmarks manager */
// change(list) gets the latest saved bookmarks and returns the new list, inside the settings write
// queue, so a bookmark added from the toolbar while an import or edit runs is never lost.
async function saveBookmarks(change) {
  await ctx.settingsStore.update("bookmarks", saved => change(saved ?? []));
  await ctx.publishBrowserState();
}

async function bookmarksState() {
  const bookmarks = (await ctx.settingsStore.load()).bookmarks ?? [];
  return {
    bookmarks,
    folders: listFolders(bookmarks),
    duplicates: findDuplicates(bookmarks).map(group => group.map(item => item.id)),
    linkStatus: Object.fromEntries(linkStatus)
  };
}

let bookmarksPublishTimer = null;

export function publishBookmarksSoon() {
  if (bookmarksPublishTimer) return;
  bookmarksPublishTimer = setTimeout(async () => {
    bookmarksPublishTimer = null;
    if (bookmarksWindow && !bookmarksWindow.isDestroyed()) bookmarksWindow.webContents.send("fox:bookmarks:state", await bookmarksState());
  }, 200);
}

export function openBookmarksWindow(focus = null) {
  if (!bookmarksWindow || bookmarksWindow.isDestroyed()) {
    bookmarksWindow = new BrowserWindow({
      width: 1080, height: 720, minWidth: 760, minHeight: 480, title: `${ctx.APP_NAME} Bookmarks`, icon: ctx.ICON_PATH, backgroundColor: pageBackground(nativeTheme.shouldUseDarkColors),
      webPreferences: { preload: join(ctx.here, "preload-ui.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    bookmarksWindow.setMenuBarVisibility(false);
    bookmarksWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    bookmarksWindow.webContents.on("will-navigate", event => event.preventDefault());
    bookmarksWindow.on("closed", () => { bookmarksWindow = null; });
    void bookmarksWindow.loadFile(join(ctx.here, "ui", "bookmarks.html"));
  }
  bookmarksWindow.show();
  if (focus) {
    const send = () => bookmarksWindow?.webContents.send("fox:bookmarks:focus", focus);
    if (bookmarksWindow.webContents.isLoading()) bookmarksWindow.webContents.once("did-finish-load", send);
    else send();
  }
  return true;
}

export function openBookmarkUrl(url, newTab = false) {
  const parsed = normalizeNavigationUrl(url);
  if (!parsed) return false;
  const { activeTabId } = ctx.tabManager.getState();
  if (newTab || !activeTabId) ctx.tabManager.createTab(parsed.href, { background: Boolean(newTab && activeTabId) });
  else ctx.tabManager.navigate(activeTabId, parsed.href);
  ctx.fox.window.focus?.();
  return true;
}

const MAX_OPEN_ALL = 30;

function openAllBookmarks(bookmarks) {
  for (const bookmark of bookmarks.slice(0, MAX_OPEN_ALL)) openBookmarkUrl(bookmark.url, true);
  if (bookmarks.length > MAX_OPEN_ALL) ctx.toast(`Opened the first ${MAX_OPEN_ALL} bookmarks`);
}

// Native menu for a folder on the bookmarks bar, with subfolders as submenus.
function bookmarkMenuTemplate(bookmarks, folder) {
  const tree = folderTree(bookmarks, folder);
  const label = text => String(text).replaceAll("&", "&&").slice(0, 80);
  const items = [
    ...tree.folders.map(child => ({ label: label(child.name), submenu: bookmarkMenuTemplate(bookmarks, child.path) })),
    ...tree.bookmarks.slice(0, 300).map(bookmark => ({ label: label(bookmark.title), click: () => openBookmarkUrl(bookmark.url) }))
  ];
  if (tree.bookmarks.length > 1) {
    items.push({ type: "separator" }, { label: `Open all ${tree.bookmarks.length} in new tabs`, click: () => openAllBookmarks(tree.bookmarks) });
  }
  return items.length ? items : [{ label: "(empty)", enabled: false }];
}

// Checks whether a bookmark still loads. Only a missing page (404/410) or a domain that no longer
// exists counts as dead; blocked, rate-limited, or slow sites are "unsure" and never removed for you.
async function probeLink(url) {
  const attempt = async method => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await session.defaultSession.fetch(url, { method, redirect: "follow", signal: controller.signal });
      return response.status;
    } finally {
      clearTimeout(timer);
      // Only the status is needed; stop the body so the connection is freed.
      controller.abort();
    }
  };
  try {
    let status = await attempt("HEAD");
    if ([400, 403, 405, 501].includes(status)) status = await attempt("GET");
    if (status < 400) return "ok";
    return status === 404 || status === 410 ? "dead" : "unsure";
  } catch (error) {
    return /ERR_NAME_NOT_RESOLVED|ERR_NAME_RESOLUTION_FAILED/u.test(String(error?.message)) ? "dead" : "unsure";
  }
}

async function checkBookmarkLinks(ids) {
  const wanted = new Set(ids);
  const targets = ((await ctx.settingsStore.load()).bookmarks ?? []).filter(bookmark => wanted.has(bookmark.id));
  for (const bookmark of targets) linkStatus.set(bookmark.id, "checking");
  publishBookmarksSoon();
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const bookmark = targets[next++];
      linkStatus.set(bookmark.id, await probeLink(bookmark.url));
      publishBookmarksSoon();
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, targets.length) }, worker));
  const counts = { ok: 0, dead: 0, unsure: 0 };
  for (const bookmark of targets) counts[linkStatus.get(bookmark.id)]++;
  return counts;
}

export async function browserProfiles() {
  return findBrowserProfiles({ localAppData: process.env.LOCALAPPDATA, roamingAppData: process.env.APPDATA });
}

export async function importFromBrowser(key, { bookmarks: wantBookmarks = true, history: wantHistory = true, preferences: wantPreferences = true } = {}) {
  const profile = (await browserProfiles()).find(item => item.key === key);
  if (!profile) throw new Error("That browser profile is no longer there.");
  const result = { bookmarks: 0, skipped: 0, history: 0 };
  if (wantBookmarks) {
    const incoming = await bookmarksFromProfile(profile.dir);
    let merged;
    await saveBookmarks(list => (merged = mergeBookmarks(list, incoming, { folder: `Imported from ${profile.label}` })).bookmarks);
    Object.assign(result, { bookmarks: merged.added, skipped: merged.skipped });
  }
  if (wantHistory) {
    result.history = ctx.historyStore.importEntries(await historyFromChromium(profile.dir, { DatabaseSync, tempDir: app.getPath("temp") }));
    ctx.historyStore.flush();
  }
  if (wantPreferences) {
    const found = await preferencesFromProfile(profile.dir, { tempDir: app.getPath("temp") });
    result.preferences = [];
    if (found.defaultZoom !== undefined) {
      await ctx.settingsStore.patch({ defaultZoom: found.defaultZoom });
      ctx.defaultZoom = found.defaultZoom;
      result.preferences.push(`default zoom ${Math.round(found.defaultZoom * 100)}%`);
    }
  }
  return result;
}

export async function importBookmarksHtml(parent = bookmarksWindow) {
  const picked = await dialog.showOpenDialog(parent, {
    title: "Import bookmarks", properties: ["openFile"], filters: [{ name: "Bookmarks file", extensions: ["html", "htm"] }]
  });
  const file = picked.filePaths?.[0];
  if (picked.canceled || !file) return { cancelled: true };
  if ((await stat(file)).size > 20 * 1024 * 1024) throw new Error("That file is too large to be a bookmarks export.");
  const incoming = parseBookmarksHtml(await readFile(file, "utf8"));
  if (!incoming.length) throw new Error("No bookmarks were found in that file.");
  let merged;
  await saveBookmarks(list => (merged = mergeBookmarks(list, incoming, { folder: "Imported bookmarks" })).bookmarks);
  return { bookmarks: merged.added, skipped: merged.skipped };
}

async function exportBookmarksToHtml() {
  const day = new Date().toISOString().slice(0, 10);
  const picked = await dialog.showSaveDialog(bookmarksWindow, {
    title: "Export bookmarks", defaultPath: join(app.getPath("documents"), `squelch-bookmarks-${day}.html`),
    filters: [{ name: "Bookmarks file", extensions: ["html"] }]
  });
  if (picked.canceled || !picked.filePath) return { cancelled: true };
  const bookmarks = (await ctx.settingsStore.load()).bookmarks ?? [];
  await writeFile(picked.filePath, exportBookmarksHtml(bookmarks), "utf8");
  return { count: bookmarks.length };
}

export function registerBookmarksManager() {
  const fromBookmarks = event => event.sender === bookmarksWindow?.webContents;
  ipcMain.handle("fox:bookmarks:open-manager", (event, focus) => {
    if (!ctx.fromUi(event) && event.sender !== ctx.settingsWindow?.webContents) return false;
    const clean = typeof focus?.id === "string" ? { id: focus.id } : focus?.import === true ? { import: true } : null;
    return openBookmarksWindow(clean);
  });
  ipcMain.handle("fox:bookmarks:folder-menu", async (event, { folder, x, y } = {}) => {
    if (!ctx.fromUi(event) || typeof folder !== "string") return false;
    const bookmarks = (await ctx.settingsStore.load()).bookmarks ?? [];
    Menu.buildFromTemplate(bookmarkMenuTemplate(bookmarks, folder)).popup({
      window: ctx.fox.window, ...(Number.isFinite(x) && Number.isFinite(y) ? { x: Math.round(x), y: Math.round(y) } : {})
    });
    return true;
  });
  const idList = ids => (Array.isArray(ids) ? ids.filter(id => typeof id === "string").slice(0, 20_000) : []);
  const bookmarkAction = (channel, run) => ipcMain.handle(channel, async (event, input) => {
    if (!fromBookmarks(event)) return { ok: false, error: "Not permitted." };
    try {
      return { ok: true, ...((await run(input ?? {})) ?? {}) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  // Deletes can be undone for a short while: the list from just before is kept.
  let undoBookmarks = null;
  const editBookmarks = (change, { undoable = false } = {}) => async input => {
    let before = [];
    let after = [];
    await saveBookmarks(list => {
      before = structuredClone(list);
      after = change(list, input);
      return after;
    });
    if (undoable) undoBookmarks = { list: before, at: Date.now() };
    return undoable ? { removed: before.length - after.length } : {};
  };
  ipcMain.handle("fox:bookmarks:state", event => (fromBookmarks(event) ? bookmarksState() : null));
  bookmarkAction("fox:bookmarks:update", editBookmarks((list, { id, changes }) => updateBookmark(list, String(id), {
    ...(typeof changes?.title === "string" ? { title: changes.title } : {}),
    ...(typeof changes?.url === "string" ? { url: changes.url } : {}),
    ...(typeof changes?.folder === "string" ? { folder: changes.folder } : {})
  })));
  bookmarkAction("fox:bookmarks:remove", editBookmarks((list, { ids }) => removeBookmarks(list, idList(ids)), { undoable: true }));
  bookmarkAction("fox:bookmarks:undo", async () => {
    if (!undoBookmarks || Date.now() - undoBookmarks.at > 60_000) throw new Error("Nothing to undo.");
    const { list } = undoBookmarks;
    undoBookmarks = null;
    await saveBookmarks(() => list);
  });
  bookmarkAction("fox:bookmarks:move", editBookmarks((list, { ids, folder }) => moveBookmarks(list, idList(ids), String(folder ?? ""))));
  bookmarkAction("fox:bookmarks:reorder", editBookmarks((list, { id, beforeId }) => reorderBookmark(list, String(id), typeof beforeId === "string" ? beforeId : null)));
  bookmarkAction("fox:bookmarks:rename-folder", editBookmarks((list, { from, to }) => renameFolder(list, String(from ?? ""), String(to ?? ""))));
  bookmarkAction("fox:bookmarks:delete-folder", editBookmarks((list, { folder }) => deleteFolder(list, String(folder ?? "")), { undoable: true }));
  bookmarkAction("fox:bookmarks:open", ({ url, newTab }) => {
    if (typeof url !== "string" || !openBookmarkUrl(url, newTab === true)) throw new Error("That address can't be opened.");
  });
  bookmarkAction("fox:bookmarks:open-all", async ({ ids }) => {
    const wanted = new Set(idList(ids));
    openAllBookmarks(((await ctx.settingsStore.load()).bookmarks ?? []).filter(bookmark => wanted.has(bookmark.id)));
  });
  bookmarkAction("fox:bookmarks:check-links", async ({ ids }) => ({ counts: await checkBookmarkLinks(idList(ids)) }));
  bookmarkAction("fox:bookmarks:sources", async () => ({ sources: (await browserProfiles()).map(({ key, label }) => ({ key, label })) }));
  bookmarkAction("fox:bookmarks:import-browser", ({ key, bookmarks, history, preferences }) =>
    importFromBrowser(String(key ?? ""), { bookmarks: bookmarks !== false, history: history !== false, preferences: preferences !== false }));
  bookmarkAction("fox:bookmarks:import-html", () => importBookmarksHtml());
  bookmarkAction("fox:bookmarks:export-html", () => exportBookmarksToHtml());
}
