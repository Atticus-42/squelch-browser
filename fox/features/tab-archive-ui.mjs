import { BrowserWindow, ipcMain, nativeTheme } from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { ctx } from "../app-context.mjs";
import { ARCHIVE_HOURS, archiveHours, createArchiveStore, pickTabsToArchive } from "../tab-archive.mjs";

export let archiveWindow = null;
let store;
let running = false;
let revision = 0;
const probes = new Map();
const signals = new Map();
const sleepingSafety = new Map();
const downloads = new Map();
const positions = new Map();
const undoBatches = new Map();

export function startTabArchive(filePath) { store = createArchiveStore({ filePath }); }
export const archivedTabs = () => store?.list() ?? [];

export function clearTabArchive() {
  store?.clear();
  revision++;
  positions.clear();
  undoBatches.clear();
  archiveWindow?.webContents.send("fox:archive:changed");
}

export function trackArchiveDownload(contents, item) {
  const id = ctx.tabManager?.getTabIdForWebContents(contents);
  if (!id) return;
  const pending = downloads.get(id) ?? new Set();
  pending.add(item);
  downloads.set(id, pending);
  item.once("done", () => { pending.delete(item); if (!pending.size) downloads.delete(id); });
}

function safetyOf(id, contents) {
  try {
    const frames = contents.mainFrame.framesInSubtree;
    const states = frames.map(frame => signals.get(id)?.get(frame));
    return {
      safetyKnown: states.length > 0 && states.every(state => state?.ready === true),
      unsavedInput: states.some(state => state?.unsavedInput),
      pictureInPicture: states.some(state => state?.pictureInPicture)
    };
  } catch { return { safetyKnown: false }; }
}

// Page tools only run in a tab's top frame, so frames inside it are read directly.
const FRAME_PROBE = `(() => {
  const dropdown = field => field.multiple ? [...field.options].some(option => option.selected !== option.defaultSelected)
    : field.selectedIndex !== Math.max([...field.options].findIndex(option => option.defaultSelected), field.size > 1 ? -1 : 0);
  const editable = document.designMode === "on"
    || Boolean(document.activeElement?.isContentEditable)
    || [...document.querySelectorAll("[contenteditable]")].some(el => el.isContentEditable && (el.textContent ?? "").trim().length > 0);
  const touched = editable || [...document.querySelectorAll("input, textarea, select")].some(field =>
    field.type === "checkbox" || field.type === "radio" ? field.checked !== field.defaultChecked
      : field.tagName === "SELECT" ? dropdown(field)
      : field.type === "file" ? field.files.length > 0
      : !["hidden", "button", "submit", "reset", "image"].includes(field.type) && field.value !== field.defaultValue);
  return { ready: document.readyState !== "loading", unsavedInput: touched, pictureInPicture: Boolean(document.pictureInPictureElement) };
})()`;

function recordSignal(id, frame, value) {
  if (!signals.has(id)) signals.set(id, new Map());
  signals.get(id).set(frame, value);
}

async function probeNestedFrame(id, frame) {
  try {
    const value = await Promise.race([frame.executeJavaScript(FRAME_PROBE), new Promise((_, reject) => setTimeout(reject, 1500))]);
    recordSignal(id, frame, { unsavedInput: value?.unsavedInput === true, pictureInPicture: value?.pictureInPicture === true, ready: value?.ready === true });
  } catch { /* an unreachable frame leaves the tab open */ }
}

export async function captureArchiveSafety(id, contents) {
  if (!contents || contents.isDestroyed()) return { safetyKnown: false };
  const token = randomUUID();
  let frames;
  try { frames = contents.mainFrame.framesInSubtree; } catch { return { safetyKnown: false }; }
  signals.delete(id);
  const top = contents.mainFrame;
  const nested = Promise.all(frames.filter(frame => frame !== top).map(frame => probeNestedFrame(id, frame)));
  const answered = await new Promise(resolve => {
    const finish = complete => {
      clearTimeout(timer);
      probes.delete(token);
      resolve(complete);
    };
    const timer = setTimeout(() => finish(false), 1500);
    probes.set(token, { id, contents, frames: new Set([top]), finish });
    try { top.send("fox:archive:probe", token); } catch { finish(false); }
  });
  await nested;
  const state = answered ? safetyOf(id, contents) : { safetyKnown: false };
  sleepingSafety.set(id, state);
  return state;
}

function eligible(win, hours) {
  const state = win.tabManager.getState();
  const views = new Map(win.tabManager.getTabViews().map(({ id, view }) => [id, view.webContents]));
  const pending = ctx.downloadManager.list().filter(item => !["completed", "cancelled"].includes(item.state));
  const tabs = state.tabs.map(tab => ({
    ...tab,
    ...(tab.pending ? { safetyKnown: true } : tab.sleeping ? sleepingSafety.get(tab.id) ?? { safetyKnown: false } : safetyOf(tab.id, views.get(tab.id))),
    audible: tab.audible || Boolean(views.get(tab.id)?.isCurrentlyAudible?.()),
    unfinishedDownload: Boolean(downloads.get(tab.id)?.size) || pending.some(item => item.referrer === tab.url || item.url === tab.url
      || (!item.referrer && item.kind === "tool")),
  }));
  return pickTabsToArchive({ ...state, tabs, split: ctx.splitForWindow(win), isPrivate: win.isPrivate, hours });
}

export async function tidyTabs({ manual = false } = {}) {
  if (running || !store) return 0;
  running = true;
  const origin = ctx.currentWindow;
  const startedRevision = revision;
  try {
    const hours = archiveHours((await ctx.settingsStore.load()).tabArchiveHours);
    if (!hours) {
      if (manual) ctx.toast("Choose an archive interval in Settings > Performance");
      return 0;
    }
    const windows = [...ctx.browserWindows].filter(win => !win.isPrivate && !win.closed);
    // Refresh every loaded old page, including subframes; a missing reply keeps the tab open.
    await Promise.all(windows.flatMap(win => {
      const state = win.tabManager.getState();
      return state.tabs.filter(tab => !tab.pending && !tab.sleeping && Date.now() - tab.lastUsedAt >= hours * 3_600_000)
        .map(tab => captureArchiveSafety(tab.id, win.tabManager.getTabViews().find(item => item.id === tab.id)?.view.webContents));
    }));
    if (revision !== startedRevision || archiveHours((await ctx.settingsStore.load()).tabArchiveHours) !== hours) return 0;
    const candidates = windows.filter(win => !win.closed).flatMap(win => {
      const state = win.tabManager.getState();
      const ids = new Set(eligible(win, hours));
      return state.tabs.filter(tab => ids.has(tab.id)).map(tab => ({
        tab, win, index: state.tabs.filter(item => item.workspaceId === tab.workspaceId).findIndex(item => item.id === tab.id),
        group: state.groups.find(group => group.id === tab.groupId)
      }));
    }).slice(0, 500);
    const batch = [];
    for (const candidate of candidates) {
      const { win, tab, group, index } = candidate;
      if (win.closed || !eligible(win, hours).includes(tab.id)) continue;
      // Persist before closing so a failed write can never lose a tab.
      const [item] = store.add([{ ...tab, groupName: group?.name ?? "", archivedAt: Date.now() }]);
      if (!item) continue;
      positions.set(item.id, { win, index, group, zoom: tab.zoom });
      if (win.tabManager.closeTab(tab.id, { remember: false })) batch.push(item.id);
      else { store.remove([item.id]); positions.delete(item.id); }
    }
    const retained = new Set(archivedTabs().map(item => item.id));
    for (const id of positions.keys()) if (!retained.has(id)) positions.delete(id);
    for (const map of [signals, sleepingSafety]) {
      const live = new Set([...ctx.browserWindows].flatMap(win => win.tabManager.getState().tabs.map(tab => tab.id)));
      for (const id of map.keys()) if (!live.has(id)) map.delete(id);
    }
    if (batch.length) {
      const token = randomUUID();
      undoBatches.set(token, batch);
      // Keep the latest few notifications usable without retaining old window objects forever.
      while (undoBatches.size > 10) undoBatches.delete(undoBatches.keys().next().value);
      const target = origin && !origin.closed ? origin : windows.find(win => !win.closed);
      target?.fox.uiView.webContents.send("fox:archive:tidied", { token, count: batch.length });
      archiveWindow?.webContents.send("fox:archive:changed");
      await ctx.publishBrowserState();
    } else if (manual) ctx.toast("No tabs need tidying");
    return batch.length;
  } finally { running = false; }
}

export async function restoreArchived(ids, { undo = false } = {}) {
  const wanted = new Set(Array.isArray(ids) ? ids.slice(0, 500) : []);
  const items = archivedTabs().filter(item => wanted.has(item.id));
  if (undo) items.sort((a, b) => (positions.get(a.id)?.index ?? 0) - (positions.get(b.id)?.index ?? 0));
  let restored = 0;
  const restoredGroups = new Map();
  for (const item of items) {
    const position = positions.get(item.id);
    let win = position?.win && !position.win.closed ? position.win
      : [...ctx.browserWindows].find(win => !win.closed && !win.isPrivate && win === ctx.currentWindow)
        ?? [...ctx.browserWindows].find(win => !win.closed && !win.isPrivate);
    if (!win) { win = await ctx.createBrowserWindow(); win.started = true; }
    const workspaceId = ctx.cachedWorkspaces.some(workspace => workspace.id === item.workspaceId) ? item.workspaceId : "default";
    const manager = win.tabManager;
    const id = manager.createTab(item.url, { background: true, lazy: true, title: item.title, favicon: item.favicon, workspaceId, zoom: position?.zoom ?? 1 });
    if (undo && position) manager.moveTab(id, position.index);
    const groupKey = `${win.id}:${workspaceId}:${position?.group?.id ?? item.groupName}`;
    const existing = position?.group && manager.getGroup(position.group.id);
    const groupId = existing?.id ?? restoredGroups.get(groupKey);
    if (item.groupName || position?.group) {
      const created = manager.groupTabs([id], groupId ? { groupId } : { name: item.groupName, color: position?.group?.color });
      restoredGroups.set(groupKey, created);
    }
    // Remove only once the replacement exists.
    store.remove([item.id]);
    positions.delete(item.id);
    restored++;
    if (!undo && items.length === 1) {
      ctx.useWindow(win);
      manager.activateTab(id);
      win.fox.window.show();
      win.fox.window.focus();
    }
  }
  archiveWindow?.webContents.send("fox:archive:changed");
  await ctx.publishBrowserState();
  return restored;
}

export function openArchiveWindow() {
  if (!archiveWindow || archiveWindow.isDestroyed()) {
    archiveWindow = new BrowserWindow({ width: 1000, height: 720, minWidth: 700, minHeight: 460,
      title: `${ctx.APP_NAME} Archived tabs`, icon: ctx.ICON_PATH, backgroundColor: nativeTheme.shouldUseDarkColors ? "#16110e" : "#e9e3de",
      webPreferences: { preload: join(ctx.here, "preload-ui.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true } });
    archiveWindow.setMenuBarVisibility(false);
    archiveWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    archiveWindow.webContents.on("will-navigate", event => event.preventDefault());
    archiveWindow.on("closed", () => { archiveWindow = null; });
    void archiveWindow.loadFile(join(ctx.here, "ui", "archive.html"));
  }
  archiveWindow.show();
  archiveWindow.focus();
}

export function registerTabArchive() {
  const fromChrome = event => [...ctx.browserWindows].some(win => !win.closed && event.sender === win.fox.uiView.webContents);
  const fromArchive = event => event.sender === archiveWindow?.webContents;
  ipcMain.on("fox:archive:safety", (event, value, token) => {
    const id = ctx.tabManager.getTabIdForWebContents(event.sender);
    const frame = event.senderFrame;
    if (!id || !frame || !value || typeof value.unsavedInput !== "boolean" || typeof value.pictureInPicture !== "boolean") return;
    if (!signals.has(id)) signals.set(id, new Map());
    const states = signals.get(id);
    for (const previous of states.keys()) if (previous.isDestroyed()) states.delete(previous);
    states.set(frame, { unsavedInput: value.unsavedInput, pictureInPicture: value.pictureInPicture, ready: value.ready === true });
    const probe = probes.get(token);
    if (probe?.id === id && probe.contents === event.sender) {
      probe.frames.delete(frame);
      if (!probe.frames.size) probe.finish(true);
    }
  });
  const action = (channel, permitted, run) => ipcMain.handle(channel, async (event, input) => {
    if (!permitted(event)) return { ok: false, error: "Not permitted." };
    try { return { ok: true, ...await run(input) }; } catch (error) { return { ok: false, error: error.message }; }
  });
  action("fox:archive:list", event => fromChrome(event) || fromArchive(event), () => ({ items: archivedTabs(), workspaces: ctx.cachedWorkspaces }));
  action("fox:archive:restore", event => fromChrome(event) || fromArchive(event), async ids => ({ restored: await restoreArchived(ids) }));
  action("fox:archive:delete", fromArchive, ids => {
    const safeIds = Array.isArray(ids) ? ids.filter(id => typeof id === "string").slice(0, 500) : [];
    store.remove(safeIds);
    for (const id of safeIds) positions.delete(id);
    void ctx.publishBrowserState();
    return {};
  });
  action("fox:archive:undo", fromChrome, async token => {
    const ids = undoBatches.get(token) ?? [];
    undoBatches.delete(token);
    return { restored: await restoreArchived(ids, { undo: true }) };
  });
  action("fox:settings:set-archive-hours", event => event.sender === ctx.settingsWindow?.webContents, async hours => {
    if (!ARCHIVE_HOURS.includes(hours)) throw new Error("Choose an archive interval.");
    const settings = await ctx.settingsStore.load();
    await ctx.settingsStore.save({ ...settings, tabArchiveHours: hours });
    await ctx.publishBrowserState();
    return {};
  });
}
