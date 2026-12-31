// Appearance (theme, accent, density, page frame) and Squelch's main menu.
import { ACCENTS, accentCss, appearanceOf, captionColors, dimmedCaptionColors, pageBackground, validAppearance, windowBackground } from "../appearance.mjs";
import { bookmarksWindow } from "./bookmarks-manager.mjs";
import { reportWindow } from "./shield-ui.mjs";
import { historyWindow } from "./history-page.mjs";
import { archiveWindow } from "./tab-archive-ui.mjs";
import { focusMenuItems } from "./focus-ui.mjs";
import { Menu, app, ipcMain, nativeTheme, webContents as allWebContents } from "electron";

import { ctx } from "../app-context.mjs";

/* Appearance: theme (system/dark/light), accent color, density, rounded page frame */
const accentKeys = new Map();

let currentAccent = "fox";

const isFoxPage = contents => {
  const url = contents?.getURL?.() ?? "";
  return url.startsWith("file:") && url.includes("/fox/ui/");
};

export async function applyAccentTo(contents) {
  if (!contents || contents.isDestroyed()) return;
  const previous = accentKeys.get(contents.id);
  if (previous) await contents.removeInsertedCSS(previous).catch(() => {});
  accentKeys.delete(contents.id);
  const css = accentCss(currentAccent);
  if (css && isFoxPage(contents)) accentKeys.set(contents.id, await contents.insertCSS(css).catch(() => null));
}

export function paintWindows() {
  const dark = nativeTheme.shouldUseDarkColors;
  for (const win of ctx.browserWindows ?? []) {
    if (win.fox.window.isDestroyed()) continue;
    win.fox.window.setBackgroundColor?.(windowBackground({ dark, isPrivate: win.isPrivate }));
    win.fox.setCaption?.(captionColors({ dark, isPrivate: win.isPrivate }), dimmedCaptionColors({ dark, isPrivate: win.isPrivate }));
  }
  for (const window of [ctx.settingsWindow, ctx.downloadsWindow, bookmarksWindow, historyWindow, reportWindow, archiveWindow]) {
    if (window && !window.isDestroyed()) window.setBackgroundColor(pageBackground(dark));
  }
}

export async function applyAppearance() {
  const settings = await ctx.settingsStore.load();
  const appearance = appearanceOf(settings);
  nativeTheme.themeSource = appearance.theme;
  currentAccent = appearance.accent;
  for (const win of ctx.browserWindows ?? []) win.fox.setFramed?.(ctx.uiPrefs(settings).roundedFrame);
  paintWindows();
  for (const contents of allWebContents.getAllWebContents()) if (isFoxPage(contents)) void applyAccentTo(contents);
}

export async function setAppearance(name, value) {
  if (!validAppearance(name, value)) return { ok: false };
  // appearanceOf also reads an old "ui" preference, taken from the latest settings inside the write queue.
  await ctx.settingsStore.update("appearance", appearance => ({ ...appearanceOf({ ui: ctx.settingsStore.get().ui, appearance }), [name]: value }));
  await applyAppearance();
  await ctx.publishBrowserState();
  return { ok: true };
}

// Squelch's main menu (≡): everything that used to need its own toolbar button, like Chrome's ⋮ menu.
export async function showAppMenu(position = {}) {
  const settings = await ctx.settingsStore.load();
  const prefs = ctx.uiPrefs(settings);
  const appearance = appearanceOf(settings);
  const { activeTabId } = ctx.tabManager.getState();
  const run = name => () => { void ctx.runCommand(name); };
  const zoom = ctx.tabManager.getState().tabs.find(tab => tab.id === activeTabId)?.zoom ?? 1;
  const update = ctx.updateSummary?.();
  // Only a finished update is offered, never one still being checked for or built.
  const updateReady = Boolean(update?.ready) && update.status !== "checking" && update.status !== "building";
  Menu.buildFromTemplate([
    ...(updateReady ? [{ label: "Restart to update Squelch", click: run("restart-to-update") }, { type: "separator" }] : []),
    { label: "New tab", accelerator: "Ctrl+T", click: () => ctx.tabManager.createTab() },
    { label: "New window", accelerator: "Ctrl+N", click: run("new-window") },
    { label: "New private window", accelerator: "Ctrl+Shift+N", click: run("private") },
    { label: "New workspace…", click: () => ctx.fox.uiView.webContents.send("fox:command", "new-workspace") },
    { type: "separator" },
    { label: "Privacy report", click: run("privacy-report") },
    { label: "History", accelerator: "Ctrl+H", click: run("history") },
    { label: "Archived tabs", accelerator: "Ctrl+Shift+H", click: run("archived-tabs") },
    { label: "Tidy tabs now", click: run("tidy-tabs") },
    { label: "Downloads", accelerator: "Ctrl+J", click: run("download-manager") },
    { label: "Bookmarks", accelerator: "Ctrl+Shift+O", click: run("bookmarks-manager") },
    { label: "Passwords", click: () => ctx.openSettingsWindow("logins") },
    ...(ctx.readingListMenu ? [await ctx.readingListMenu()] : []),
    ...(ctx.otherDeviceTabsMenu?.() ? [ctx.otherDeviceTabsMenu()] : []),
    { type: "separator" },
    { label: `Zoom (${Math.round(zoom * 100)}%)`, submenu: [
      { label: "Zoom in", accelerator: "Ctrl+=", click: run("zoom-in") },
      { label: "Zoom out", accelerator: "Ctrl+-", click: run("zoom-out") },
      { label: "Reset to 100%", accelerator: "Ctrl+0", click: run("zoom-reset") }
    ] },
    { label: "Find in page…", accelerator: "Ctrl+F", click: run("find") },
    { label: "Translate page", accelerator: "Ctrl+Shift+Y", click: run("translate") },
    { label: "Take screenshot", accelerator: "Ctrl+Shift+S", click: run("screenshot") },
    { label: "Reader view", accelerator: "F9", click: run("reader") },
    { label: "Command bar", accelerator: "Ctrl+K", click: run("command-bar") },
    { type: "separator" },
    // Their toolbar buttons only show while they are in use.
    { label: "Focus session", submenu: focusMenuItems() },
    ...(ctx.currentWindow?.isPrivate ? [] : [
      { label: "Fact-check this page", click: run("fact-check") },
      { label: "Extensions", click: () => ctx.fox.uiView.webContents.send("fox:command", "extensions") }
    ]),
    { type: "separator" },
    { label: "Appearance", submenu: [
      ...["system", "dark", "light"].map(theme => ({
        label: { system: "Match Windows", dark: "Dark", light: "Light" }[theme], type: "radio", checked: appearance.theme === theme,
        click: () => { void setAppearance("theme", theme); }
      })),
      { type: "separator" },
      { label: "Accent colour", submenu: Object.entries(ACCENTS).map(([id, accent]) => ({
        label: accent.name, type: "radio", checked: appearance.accent === id, click: () => { void setAppearance("accent", id); }
      })) },
      { label: "Compact layout", type: "checkbox", checked: appearance.density === "compact", click: () => { void setAppearance("density", appearance.density === "compact" ? "comfortable" : "compact"); } },
      { label: "Rounded page frame", type: "checkbox", checked: prefs.roundedFrame, click: () => { void ctx.setUiPref("roundedFrame", !prefs.roundedFrame); } },
      { type: "separator" },
      { label: "Vertical tabs", type: "checkbox", accelerator: "Ctrl+Shift+,", checked: prefs.verticalTabs, click: run("toggle-vertical-tabs") },
      { label: "Auto-hide toolbars", type: "checkbox", accelerator: "Ctrl+Alt+C", checked: prefs.autoHideToolbars, click: run("toggle-autohide") },
      { label: "Show bookmarks bar", submenu: [["always", "Always"], ["newtab", "Only on new tabs"], ["never", "Never"]].map(([mode, label]) => ({
        label, type: "radio", checked: appearance.bookmarksBar === mode, click: () => { void setAppearance("bookmarksBar", mode); }
      })) }
    ] },
    { type: "separator" },
    { label: "Settings", accelerator: "Ctrl+,", click: () => ctx.openSettingsWindow() },
    { label: "Welcome tour", click: run("welcome") },
    { label: "Exit", click: () => app.quit() }
  ]).popup({ window: ctx.fox.window, ...(Number.isFinite(position.x) && Number.isFinite(position.y) ? { x: Math.round(position.x) - 280, y: Math.round(position.y) } : {}) });
  return true;
}

export function registerAppearance() {
  ipcMain.handle("fox:app-menu", (event, { x, y } = {}) => ctx.fromUi(event) && showAppMenu({ x, y }));
  ctx.loginSetting("fox:settings:appearance", async ({ name, value }) => {
    const result = await setAppearance(String(name), String(value));
    if (!result.ok) throw new Error("That appearance option isn't available.");
  });
}
