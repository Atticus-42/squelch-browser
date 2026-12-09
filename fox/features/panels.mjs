// Web panels: sites pinned to a side panel beside the page, like Vivaldi and Opera.
import { buildContextMenuTemplate } from "../context-menu.mjs";
import { fillTemplate } from "../search-engines.mjs";
import { normalizeNavigationUrl, pageNavigationAllowed } from "../url-policy.mjs";
import { Menu, WebContentsView, clipboard, ipcMain } from "electron";
import { randomUUID } from "node:crypto";

import { ctx } from "../app-context.mjs";

/* Web panels: sites pinned to a side panel (messengers, music), like Vivaldi and Opera */
const PANEL_WIDTHS = Object.freeze([360, 420, 520, 680]);

const MAX_PANELS = 12;

// Views by "<partition>|<panel id>": a panel opened in a workspace or a private window uses that
// window's browsing session (its sign-ins, or none), never the default one.
const panelViews = new Map();
const keyOf = (id, partition) => `${partition ?? ""}|${id}`;
const currentPartition = () => ctx.partitionFor?.(ctx.tabManager?.getActiveWorkspace?.()) ?? undefined;
const viewOf = id => panelViews.get(keyOf(id, currentPartition()));

export const panelFavicons = new Map();

export let activePanel = null;

export let lastPanel = null;

export function panelsOf(settings) {
  return (Array.isArray(settings?.webPanels) ? settings.webPanels : [])
    .filter(item => typeof item?.id === "string" && normalizeNavigationUrl(item.url)).slice(0, MAX_PANELS);
}

export function panelWidth(settings) {
  return PANEL_WIDTHS.includes(settings?.webPanelWidth) ? settings.webPanelWidth : 420;
}

function panelView(panel) {
  const partition = currentPartition();
  const key = keyOf(panel.id, partition);
  if (panelViews.has(key)) return panelViews.get(key);
  const view = new WebContentsView({ webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, ...(partition ? { partition } : {}) } });
  const contents = view.webContents;
  // The same navigation rules as tabs: no data:, browser pages or files, and redirects stay on the web.
  contents.on("will-navigate", event => {
    if (event?.isMainFrame === false) return;
    let initiatorOrigin = "";
    try { initiatorOrigin = event?.initiator?.origin ?? ""; } catch { /* the frame is gone */ }
    if (!pageNavigationAllowed({ from: contents.getURL(), to: event?.url, initiatorOrigin })) event.preventDefault();
  });
  contents.on("will-redirect", (event, url) => {
    if ((event?.isMainFrame ?? true) && !normalizeNavigationUrl(event?.url ?? url)) event.preventDefault();
  });
  contents.on("render-process-gone", () => {
    // A crashed panel is rebuilt the next time it is shown.
    panelContentsIds.delete(contents.id);
    if (panelViews.get(key) === view) panelViews.delete(key);
  });
  // Links that open new windows go to normal Squelch tabs.
  contents.setWindowOpenHandler(details => {
    const target = normalizeNavigationUrl(details?.url);
    if (target) ctx.tabManager.createTab(target.href, { openerId: ctx.tabManager.getState().activeTabId });
    return { action: "deny" };
  });
  contents.on("page-favicon-updated", (_event, favicons) => {
    const icon = favicons?.find(url => /^https:\/\//u.test(url));
    if (icon && panelFavicons.get(panel.id) !== icon) {
      panelFavicons.set(panel.id, icon);
      void ctx.publishBrowserState();
    }
  });
  contents.on("context-menu", (_event, params) => {
    const template = buildContextMenuTemplate(params, { page: true, canGoBack: contents.navigationHistory.canGoBack(), canGoForward: contents.navigationHistory.canGoForward(), searchName: ctx.searchSettings.engine.name }, {
      openTab: url => ctx.tabManager.createTab(url, { background: true }),
      copyText: text => clipboard.writeText(text),
      copyImageAt: (x, y) => contents.copyImageAt?.(x, y),
      search: text => ctx.tabManager.createTab(fillTemplate(ctx.searchSettings.engine.url, text.slice(0, 500))),
      edit: command => contents[command]?.(),
      back: () => contents.navigationHistory.goBack(),
      forward: () => contents.navigationHistory.goForward(),
      reload: () => contents.reload(),
      find: () => {},
      reader: () => {},
      downloadLink: () => {},
      downloadAllLinks: () => {},
      pictureInPicture: (x, y) => { void ctx.pictureInPicture(contents, x, y); }
    }).filter(item => !["Find in pa&ge…", "Reader &view", "&Download all links…", "Save lin&k with Squelch"].includes(item.label));
    if (template.length) Menu.buildFromTemplate(template).popup({ window: ctx.fox.window });
  });
  panelContentsIds.add(contents.id);
  void contents.loadURL(normalizeNavigationUrl(panel.url).href).catch(() => {});
  panelViews.set(key, view);
  return view;
}

// Closes the panels of one browsing session (a private window's, when private browsing ends).
export function closePanelsFor(partition) {
  for (const [key, view] of [...panelViews]) {
    if (!key.startsWith(`${partition ?? ""}|`)) continue;
    panelContentsIds.delete(view.webContents.id);
    view.webContents.close?.();
    panelViews.delete(key);
  }
}

export const panelContentsIds = new Set();

// Each browser window has its own open panel; main.mjs swaps this state when focus moves.
export function swapPanelWindow(from, to) {
  if (from) from.panel = { activePanel, lastPanel };
  activePanel = to?.panel?.activePanel ?? null;
  lastPanel = to?.panel?.lastPanel ?? null;
}

export async function showPanel(id) {
  const settings = await ctx.settingsStore.load();
  const panel = panelsOf(settings).find(item => item.id === id);
  if (!panel || activePanel === id) {
    activePanel = null;
    ctx.fox.attachSideView(null);
  } else {
    activePanel = id;
    lastPanel = id;
    ctx.fox.attachSideView(panelView(panel), panelWidth(settings));
  }
  await ctx.publishBrowserState();
  return true;
}

export async function addPanel(url, title = "") {
  const parsed = normalizeNavigationUrl(String(url ?? ""));
  if (!parsed) throw new Error("Enter a web address for the panel.");
  const settings = await ctx.settingsStore.load();
  const panels = panelsOf(settings);
  if (panels.length >= MAX_PANELS) throw new Error(`Squelch keeps up to ${MAX_PANELS} web panels.`);
  const existing = panels.find(item => new URL(item.url).origin === parsed.origin);
  if (existing) return showPanel(existing.id);
  const panel = { id: randomUUID(), url: parsed.href, title: String(title || parsed.hostname.replace(/^www\./u, "")).slice(0, 60) };
  await ctx.settingsStore.save({ ...settings, webPanels: [...panels, panel] });
  return showPanel(panel.id);
}

async function removePanel(id) {
  const settings = await ctx.settingsStore.load();
  await ctx.settingsStore.save({ ...settings, webPanels: panelsOf(settings).filter(item => item.id !== id) });
  if (activePanel === id) {
    activePanel = null;
    ctx.fox.attachSideView(null);
  }
  for (const [key, view] of [...panelViews]) {
    if (!key.endsWith(`|${id}`)) continue;
    panelContentsIds.delete(view.webContents.id);
    view.webContents.close?.();
    panelViews.delete(key);
  }
  panelFavicons.delete(id);
  if (lastPanel === id) lastPanel = null;
  await ctx.publishBrowserState();
}

async function setPanelWidth(width) {
  if (!PANEL_WIDTHS.includes(width)) return false;
  const settings = await ctx.settingsStore.load();
  await ctx.settingsStore.save({ ...settings, webPanelWidth: width });
  const panel = panelsOf(settings).find(item => item.id === activePanel);
  if (panel) ctx.fox.attachSideView(panelView(panel), width);
  await ctx.publishBrowserState();
  return true;
}

async function showPanelMenu(id) {
  const settings = await ctx.settingsStore.load();
  const panel = panelsOf(settings).find(item => item.id === id);
  if (!panel) return false;
  const contents = viewOf(id)?.webContents;
  Menu.buildFromTemplate([
    { label: "Reload", enabled: Boolean(contents), click: () => contents?.reload() },
    { label: "Go to start page", enabled: Boolean(contents), click: () => { void contents?.loadURL(panel.url).catch(() => {}); } },
    { label: "Open in a tab", click: () => ctx.tabManager.createTab(contents?.getURL() || panel.url) },
    { label: "Width", submenu: PANEL_WIDTHS.map(width => ({ label: `${width} px`, type: "radio", checked: panelWidth(settings) === width, click: () => { void setPanelWidth(width); } })) },
    { type: "separator" },
    { label: `Remove ${panel.title}`, click: () => { void removePanel(id); } }
  ]).popup({ window: ctx.fox.window });
  return true;
}

export function registerPanels() {
  ipcMain.handle("fox:panels:toggle", (event, id) => ctx.fromUi(event) && typeof id === "string" && showPanel(id));
  ipcMain.handle("fox:panels:menu", (event, id) => ctx.fromUi(event) && typeof id === "string" && showPanelMenu(id));
  ipcMain.handle("fox:panels:add", async (event, { url, title } = {}) => {
    if (!ctx.fromUi(event)) return { ok: false };
    try {
      await addPanel(url, title);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle("fox:panels:nav", (event, { action } = {}) => {
    if (!ctx.fromUi(event) || !activePanel) return false;
    const contents = viewOf(activePanel)?.webContents;
    if (!contents) return false;
    if (action === "back" && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
    else if (action === "reload") contents.reload();
    else if (action === "close") void showPanel(activePanel);
    return true;
  });
}
