// Chrome extensions from the Chrome Web Store: add (with Chrome-style "It can:" consent), pin to
// the toolbar, open their popups, right-click menus, enable/disable/remove, and keep them updated.
// electron-chrome-extensions (GPL-3.0) provides the chrome.* APIs Electron lacks (action popups,
// tabs, windows, context menus). Private windows never run extensions, like Chrome's default.
import { MAX_CRX_BYTES, crxDownloadUrl, isWebStoreDetailPage, openCrx, unpackCrx, webStoreId } from "../crx.mjs";
import { compatibility, createExtensionRegistry, localizedName, newerVersion, permissionWarnings, updateCheckUrl } from "../extensions.mjs";
import { PRIVATE_PARTITION } from "../downloads.mjs";
import { DEFAULT_WORKSPACE } from "../tabs.mjs";
import { runCommand, tarPath } from "../updater.mjs";
import { ElectronChromeExtensions } from "electron-chrome-extensions";
import { Menu, app, dialog, ipcMain, net, session } from "electron";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

import { ctx } from "../app-context.mjs";
import { attachExtensionApis, prepareExtensionSession } from "./coding-tools-ui.mjs";

const STORE_HOME = "https://chromewebstore.google.com/category/extensions";
const UPDATE_EVERY_MS = 6 * 60 * 60 * 1000;
const WORKSPACE_PARTITION = /^persist:fox-ws-(.+)$/u;

let registry = null;
const instances = new Map(); // session -> ElectronChromeExtensions
const ready = new Map(); // session -> promise: its extensions have loaded
const sessionWorkspaces = new Map(); // session -> workspace id
const loadErrors = new Map(); // extension id -> message
const extensionsFolder = () => join(app.getPath("userData"), "extensions");
const chromeVersion = () => process.versions.chrome;

const isPrivateSession = ses => ses === session.fromPartition(PRIVATE_PARTITION);

function workspaceOfSession(ses) {
  if (ses === session.defaultSession) return DEFAULT_WORKSPACE;
  return sessionWorkspaces.get(ses) ?? null;
}

// The session's name for the crx-msg-remote channel the toolbar uses.
export function extensionPartitionFor(workspaceId) {
  if (!registry?.all().some(item => item.enabled)) return null;
  if (!workspaceId || workspaceId === DEFAULT_WORKSPACE) return "_self";
  if (workspaceId === "private") return null;
  return `persist:fox-ws-${workspaceId}`;
}

function publish() {
  const contents = ctx.settingsWindow?.webContents;
  if (contents && !contents.isDestroyed()) contents.send("fox:settings:extensions", listForSettings());
  void ctx.publishBrowserState?.();
}

export function toolbarExtensions() {
  return (registry?.all() ?? []).filter(item => item.enabled).map(({ id, name, pinned }) => ({ id, name, pinned }));
}

// Whether there is any extension at all, also one that is switched off: the toolbar button stays for those.
export const extensionsInstalled = () => (registry?.all() ?? []).length > 0;

function listForSettings() {
  return (registry?.all() ?? []).map(item => ({ ...item, error: loadErrors.get(item.id) ?? "" }));
}

async function loadInto(ses, id) {
  const extensions = ses.extensions;
  if (extensions.getExtension(id)) extensions.removeExtension(id);
  try {
    await extensions.loadExtension(join(extensionsFolder(), id), { allowFileAccess: false });
    loadErrors.delete(id);
  } catch (error) {
    // "Loading extension at C:\...\<id> failed with: <reason>" -> the reason.
    const message = String(error?.message ?? error);
    loadErrors.set(id, (/failed with:\s*(.+)$/su.exec(message)?.[1] ?? message).trim().slice(0, 240));
  }
}

function unloadEverywhere(id) {
  for (const ses of instances.keys()) {
    if (ses.extensions.getExtension(id)) ses.extensions.removeExtension(id);
  }
}

async function loadEverywhere(id) {
  for (const ses of instances.keys()) await loadInto(ses, id);
}

/* The tab and window callbacks the extension APIs need (chrome.tabs.create, chrome.windows.create...). */
function normalWindows() {
  return [...(ctx.browserWindows ?? [])].filter(win => !win.isPrivate && !win.closed);
}

async function createTabFor(ses, details = {}) {
  const workspaceId = workspaceOfSession(ses) ?? DEFAULT_WORKSPACE;
  const windows = normalWindows();
  let target = windows.find(win => win.fox.window.id === details.windowId)
    ?? (ctx.currentWindow && !ctx.currentWindow.isPrivate ? ctx.currentWindow : windows.at(-1));
  if (!target) target = await ctx.newBrowserWindow();
  ctx.useWindow(target);
  const id = target.tabManager.createTab(details.url || undefined, { background: details.active === false, workspaceId });
  if (details.active !== false && target.tabManager.getActiveWorkspace() !== workspaceId) target.tabManager.switchWorkspace(workspaceId);
  const view = target.tabManager.getTabViews().find(item => item.id === id)?.view;
  return [view.webContents, target.fox.window];
}

// The tab being handed to the extension system right now. That library takes every tab it starts
// tracking as the active one and asks to switch to it, which would bring a tab opened in the
// background (Ctrl+click, middle-click) to the front; that request is ignored.
let addingTab = null;
// Set while Squelch tells the extension system which tab is in front: it answers by asking to switch to
// that same tab, which is only an echo (and would pull the browser window in front of other windows).
let reporting = false;

function selectTabFor(contents) {
  if (contents === addingTab || reporting) return;
  const id = ctx.tabManager.getTabIdForWebContents(contents);
  const win = id && ctx.windowOfTab(id);
  if (!win) return;
  ctx.useWindow(win);
  win.tabManager.activateTab(id);
  win.fox.window.focus();
}

async function createWindowFor(ses, details = {}) {
  const urls = [].concat(details.url ?? []).filter(url => typeof url === "string");
  const win = await ctx.createBrowserWindow();
  const workspaceId = workspaceOfSession(ses) ?? DEFAULT_WORKSPACE;
  if (workspaceId !== DEFAULT_WORKSPACE) win.tabManager.switchWorkspace(workspaceId);
  else if (!urls.length) win.tabManager.createTab();
  for (const url of urls) win.tabManager.createTab(url, { workspaceId });
  win.started = true;
  return win.fox.window;
}

function instanceFor(ses) {
  if (!ses || isPrivateSession(ses)) return null;
  if (instances.has(ses)) return instances.get(ses);
  prepareExtensionSession(ses);
  const extensions = new ElectronChromeExtensions({
    license: "GPL-3.0",
    session: ses,
    createTab: details => createTabFor(ses, details),
    selectTab: contents => selectTabFor(contents),
    removeTab: contents => {
      const id = ctx.tabManager.getTabIdForWebContents(contents);
      if (id) ctx.tabManager.closeTab(id);
    },
    createWindow: details => createWindowFor(ses, details),
    removeWindow: window => { if (!window.isDestroyed()) window.close(); }
  });
  attachExtensionApis(extensions, ses);
  instances.set(ses, extensions);
  ready.set(ses, Promise.all(registry.all().filter(item => item.enabled).map(item => loadInto(ses, item.id))));
  return extensions;
}

/* Hooks main.mjs calls. */
export function extensionTabCreated(contents, win, workspaceId) {
  if (win.isPrivate || !registry) return;
  if (workspaceId && workspaceId !== DEFAULT_WORKSPACE) sessionWorkspaces.set(contents.session, workspaceId);
  const extensions = instanceFor(contents.session);
  addingTab = contents;
  try {
    extensions?.addTab(contents, win.fox.window);
  } finally {
    addingTab = null;
  }
  // Then tell it which tab really is in front, so extensions see the right active tab.
  if (extensions && win.tabManager.getTabIdForWebContents(contents) !== win.tabManager.getState().activeTabId) extensionActiveTabChanged(win);
}

export function extensionActiveTabChanged(win) {
  if (!registry || win.isPrivate) return;
  const { activeTabId } = win.tabManager.getState();
  const contents = win.tabManager.getTabViews().find(item => item.id === activeTabId)?.view?.webContents;
  if (!contents || contents.isDestroyed()) return;
  const extensions = instances.get(contents.session);
  reporting = true;
  try {
    extensions?.selectTab(contents);
  } catch {
    // Not a tab the extension system knows yet.
  } finally {
    reporting = false;
  }
}

export function extensionMenuItems(contents, params) {
  const extensions = instances.get(contents.session);
  if (!extensions) return [];
  try {
    return extensions.getContextMenuItems(contents, params);
  } catch {
    return [];
  }
}

/* Adding, updating and removing. */
async function readMessages(folder, locale) {
  if (!locale) return {};
  try {
    return JSON.parse((await readFile(join(folder, "_locales", locale, "messages.json"), "utf8")).replace(/^﻿/u, ""));
  } catch {
    return {};
  }
}

async function download(id) {
  const response = await net.fetch(crxDownloadUrl(id, chromeVersion()));
  if (!response.ok) throw new Error(response.status === 204 ? "The Chrome Web Store has no such extension." : `The Chrome Web Store answered ${response.status}.`);
  const declared = Number(response.headers.get("content-length"));
  if (declared > MAX_CRX_BYTES) throw new Error("That extension is too large.");
  const file = Buffer.from(await response.arrayBuffer());
  if (file.length > MAX_CRX_BYTES) throw new Error("That extension is too large.");
  return openCrx(file, id);
}

async function unpack(crx) {
  await mkdir(extensionsFolder(), { recursive: true });
  const unpacked = await unpackCrx(crx, extensionsFolder(), { run: runCommand, tar: tarPath() });
  const messages = await readMessages(unpacked.path, unpacked.manifest.default_locale);
  return { ...unpacked, name: localizedName(unpacked.manifest, messages) };
}

export async function installExtension(input, parent) {
  if (!registry) throw new Error("Extensions aren't ready yet.");
  const id = webStoreId(input);
  if (!id) throw new Error("Paste a Chrome Web Store link (chromewebstore.google.com/detail/…) or an extension ID.");
  const existing = registry.get(id);
  const crx = await download(id);
  if (existing) unloadEverywhere(id);
  const unpacked = await unpack(crx);
  const { manifest, name } = unpacked;
  if (!existing) {
    const { works, missing } = compatibility(manifest);
    if (!works) {
      await rm(unpacked.path, { recursive: true, force: true });
      throw new Error(`${name} needs Chrome's blocking rules (declarativeNetRequest), which Squelch's engine doesn't have. Squelch's own blocker — the shield in the address bar — already blocks ads and trackers.`);
    }
    const warnings = permissionWarnings(manifest);
    const choice = await dialog.showMessageBox(parent, {
      type: "question",
      title: "Add extension",
      message: `Add “${name}”?`,
      detail: [
        warnings.length ? `It can:\n• ${warnings.join("\n• ")}` : "It doesn't ask for any special access.",
        missing.length ? `\n\nIt may not fully work in Squelch: it uses ${missing.join(", ")}.` : "",
        "\n\nExtensions don't run in private windows."
      ].join(""),
      buttons: ["Add extension", "Cancel"],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
    if (choice.response !== 0) {
      await rm(unpacked.path, { recursive: true, force: true });
      return { cancelled: true };
    }
  }
  await registry.add({ id, name, version: String(manifest.version ?? "") });
  if (registry.get(id).enabled) await loadEverywhere(id);
  publish();
  if (!existing) ctx.toast?.(`Added ${name} — find it in the extensions menu (puzzle piece)`);
  return { id, name, version: manifest.version, updated: Boolean(existing) };
}

async function setEnabled(id, enabled) {
  const item = await registry.update(id, { enabled });
  if (!item) throw new Error("No such extension.");
  if (enabled) await loadEverywhere(id);
  else unloadEverywhere(id);
  publish();
  return item;
}

async function setPinned(id, pinned) {
  const item = await registry.update(id, { pinned });
  publish();
  return item;
}

async function removeExtension(id) {
  if (!registry.get(id)) return false;
  unloadEverywhere(id);
  await registry.remove(id);
  loadErrors.delete(id);
  await rm(join(extensionsFolder(), id), { recursive: true, force: true });
  // Its saved data goes too, like Chrome's "Remove".
  for (const ses of instances.keys()) await ses.clearStorageData({ origin: `chrome-extension://${id}` }).catch(() => {});
  publish();
  return true;
}

async function updateAll() {
  let updated = 0;
  for (const item of registry?.all() ?? []) {
    try {
      const response = await net.fetch(updateCheckUrl(item.id, item.version, chromeVersion()));
      const version = newerVersion(await response.text());
      if (!version || version === item.version) continue;
      const crx = await download(item.id);
      unloadEverywhere(item.id);
      const unpacked = await unpack(crx);
      await registry.update(item.id, { version: String(unpacked.manifest.version ?? version), name: unpacked.name });
      if (item.enabled) await loadEverywhere(item.id);
      updated++;
    } catch (error) {
      loadErrors.set(item.id, `Update failed: ${String(error?.message ?? error).slice(0, 160)}`);
      if (item.enabled && existsSync(join(extensionsFolder(), item.id))) await loadEverywhere(item.id);
    }
  }
  publish();
  return updated;
}

// An extension's current toolbar icon (it can change per tab) as a data: URL.
async function actionIcon({ id, tabId, partition } = {}) {
  if (!/^[a-p]{32}$/u.test(String(id ?? ""))) return null;
  const ses = !partition || partition === "_self" ? session.defaultSession : WORKSPACE_PARTITION.test(partition) ? session.fromPartition(partition) : null;
  const extensions = ses && instances.get(ses);
  if (!extensions) return null;
  const query = Number.isInteger(tabId) && tabId >= 0 ? `?tabId=${tabId}` : "";
  const response = await extensions.api.browserAction.handleCRXRequest({ url: `crx://extension-icon/${id}/32/2${query}` });
  if (!response?.ok) return null;
  return `data:image/png;base64,${Buffer.from(await response.arrayBuffer()).toString("base64")}`;
}

/* The puzzle-piece menu: open an extension, pin it, or manage extensions. */
async function showExtensionsMenu({ x, y, anchor } = {}) {
  const list = toolbarExtensions();
  const win = ctx.currentWindow;
  const partition = win?.isPrivate ? null : extensionPartitionFor(ctx.tabManager.getActiveWorkspace());
  const open = id => {
    const { activeTabId } = win.tabManager.getState();
    const contents = win.tabManager.getTabViews().find(item => item.id === activeTabId)?.view?.webContents;
    const extensions = contents && instances.get(contents.session);
    if (!extensions) return;
    try {
      extensions.api.browserAction.activate({ type: "frame", sender: win.fox.uiView.webContents }, {
        eventType: "click", extensionId: id, tabId: contents.id, alignment: "bottom left",
        anchorRect: anchor && Number.isFinite(anchor.x) ? anchor : { x: Math.round(x ?? 0), y: Math.round(y ?? 0), width: 1, height: 1 }
      });
    } catch (error) {
      ctx.toast?.(`Couldn't open the extension: ${error.message}`);
    }
  };
  const template = [
    ...(list.length && partition ? list.map(item => ({ label: item.name.replaceAll("&", "&&"), click: () => open(item.id) })) : [{ label: ctx.currentWindow?.isPrivate ? "Extensions don't run in private windows" : "No extensions yet", enabled: false }]),
    { type: "separator" },
    ...(list.length ? [{
      label: "Pin to toolbar",
      submenu: list.map(item => ({ label: item.name.replaceAll("&", "&&"), type: "checkbox", checked: item.pinned, click: () => { void setPinned(item.id, !item.pinned); } }))
    }] : []),
    { label: "Get extensions from the Chrome Web Store", click: () => { ctx.tabManager.createTab(STORE_HOME); } },
    { label: "Manage extensions…", click: () => ctx.openSettingsWindow("extensions") }
  ];
  Menu.buildFromTemplate(template).popup({ window: ctx.fox.window, ...(Number.isFinite(x) && Number.isFinite(y) ? { x: Math.round(x), y: Math.round(y) } : {}) });
  return true;
}

export async function startExtensions() {
  registry = createExtensionRegistry({ filePath: join(app.getPath("userData"), "extensions.json") });
  await registry.load();
  instanceFor(session.defaultSession);
  // Extensions are in place before the first pages load, so their content scripts run there too.
  await ready.get(session.defaultSession);
  const check = () => { void updateAll().catch(() => {}); };
  setTimeout(check, 10 * 60 * 1000).unref?.();
  setInterval(check, UPDATE_EVERY_MS).unref?.();
}

export function registerExtensions() {
  ipcMain.handle("fox:extensions:icon", (event, input) => (ctx.fromUi(event) ? actionIcon(input).catch(() => null) : null));
  ipcMain.handle("fox:extensions:menu", (event, position = {}) => ctx.fromUi(event) && showExtensionsMenu(position));
  // "Add to Squelch" on a Chrome Web Store page.
  ipcMain.handle("fox:extensions:install", async (event, { url } = {}) => {
    if (!ctx.fromUi(event)) return { ok: false };
    try {
      return { ok: true, ...(await installExtension(url, ctx.fox.window)) };
    } catch (error) {
      ctx.toast?.(error.message);
      return { ok: false, error: error.message };
    }
  });
  ctx.loginSetting("fox:settings:extensions:icon", async input => ({ icon: await actionIcon({ id: input.id }).catch(() => null) }));
  ctx.loginSetting("fox:settings:extensions:list", () => ({ extensions: listForSettings() }));
  ctx.loginSetting("fox:settings:extensions:install", input => installExtension(String(input.input ?? ""), ctx.settingsWindow));
  ctx.loginSetting("fox:settings:extensions:set", async input => {
    const id = String(input.id ?? "");
    if (typeof input.enabled === "boolean") await setEnabled(id, input.enabled);
    if (typeof input.pinned === "boolean") await setPinned(id, input.pinned);
    return { extensions: listForSettings() };
  });
  ctx.loginSetting("fox:settings:extensions:remove", async input => ({ removed: await removeExtension(String(input.id ?? "")), extensions: listForSettings() }));
  ctx.loginSetting("fox:settings:extensions:update", async () => ({ updated: await updateAll(), extensions: listForSettings() }));
  ctx.loginSetting("fox:settings:extensions:store", () => {
    ctx.tabManager.createTab(STORE_HOME);
    return {};
  });
}

export { isWebStoreDetailPage };
