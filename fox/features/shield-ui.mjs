import { BrowserWindow, ipcMain, nativeTheme } from "electron";
import { pageBackground } from "../appearance.mjs";
import { join } from "node:path";
import { ctx } from "../app-context.mjs";
import { createShieldStore } from "../shield-store.mjs";
import { emptyCounts, rankDomains } from "../shield-stats.mjs";

let store;
let reportPrivate = false;
export let reportWindow = null;
const pages = new Map();
export function startShield(directory) { store = createShieldStore(join(directory, "shield-statistics.json")); }
export function flushShield() { store?.flush(); }
export function resetShieldPage(id) { pages.delete(id); }
export function shieldPage(id) {
  const page = pages.get(id);
  return { counts: { ...(page?.counts ?? emptyCounts()) }, domains: rankDomains(page?.domains ?? {}, 5), document: page?.document ?? 0 };
}
let sequence = 0;
export function beginShieldPage(id) {
  pages.set(id, { counts: emptyCounts(), domains: {}, document: ++sequence });
}
export function recordShieldEvent(id, category, domain, isPrivate) {
  const page = pages.get(id);
  if (!page || !Object.hasOwn(page.counts, category)) return;
  page.counts[category]++;
  if (domain) page.domains[domain] = (page.domains[domain] ?? 0) + 1;
  store?.record({ category, domain, private: isPrivate });
}
export function openShieldWindow() {
  reportPrivate = Boolean(ctx.currentWindow?.isPrivate);
  if (!reportWindow || reportWindow.isDestroyed()) {
    reportWindow = new BrowserWindow({
      width: 1000, height: 780, minWidth: 600, minHeight: 460, title: "Squelch Privacy report", icon: ctx.ICON_PATH,
      backgroundColor: pageBackground(nativeTheme.shouldUseDarkColors),
      webPreferences: { preload: join(ctx.here, "preload-ui.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    reportWindow.setMenuBarVisibility(false);
    reportWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    reportWindow.webContents.on("will-navigate", event => event.preventDefault());
    reportWindow.webContents.on("did-finish-load", () => { void ctx.applyAccentTo?.(reportWindow?.webContents); });
    reportWindow.on("closed", () => { reportWindow = null; });
    void reportWindow.loadFile(join(ctx.here, "ui", "shield.html"));
  }
  reportWindow.show();
  reportWindow.focus();
  return true;
}
export function registerShield() {
  const trusted = event => event.sender === reportWindow?.webContents && event.senderFrame === event.sender.mainFrame;
  ipcMain.handle("fox:shield:report", event => trusted(event) ? { ...store.report(), privateTheme: reportPrivate } : null);
  ipcMain.handle("fox:shield:reset", event => trusted(event) ? { ok: store.reset() } : { ok: false });
}
