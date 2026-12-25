// The history window, recently closed tabs, forgetting a site, and clearing browsing data.
import { DEFAULT_WORKSPACE } from "../tabs.mjs";
import { openBookmarkUrl } from "./bookmarks-manager.mjs";
import { BrowserWindow, ipcMain, nativeTheme, session } from "electron";
import { pageBackground } from "../appearance.mjs";
import { join } from "node:path";

import { ctx } from "../app-context.mjs";
import { forgetBrowsing } from "../forget-browsing.mjs";
import { refreshStartPages } from "./start-page.mjs";
import { clearTabArchive } from "./tab-archive-ui.mjs";

export let historyWindow = null;

/* History */
export function openHistoryWindow({ clear = false } = {}) {
  if (!historyWindow || historyWindow.isDestroyed()) {
    historyWindow = new BrowserWindow({
      width: 1000, height: 720, minWidth: 700, minHeight: 460, title: `${ctx.APP_NAME} History`, icon: ctx.ICON_PATH, backgroundColor: pageBackground(nativeTheme.shouldUseDarkColors),
      webPreferences: { preload: join(ctx.here, "preload-ui.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    historyWindow.setMenuBarVisibility(false);
    historyWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    historyWindow.webContents.on("will-navigate", event => event.preventDefault());
    historyWindow.on("closed", () => { historyWindow = null; });
    void historyWindow.loadFile(join(ctx.here, "ui", "history.html"));
  }
  historyWindow.show();
  historyWindow.focus();
  if (clear) {
    const send = () => historyWindow?.webContents.send("fox:history:show-clear");
    if (historyWindow.webContents.isLoading()) historyWindow.webContents.once("did-finish-load", send);
    else send();
  }
  return true;
}

// Every browsing session: the default one plus one per extra workspace.
export function browsingSessions() {
  return [session.defaultSession, ...ctx.cachedWorkspaces.filter(item => item.id !== DEFAULT_WORKSPACE)
    .map(item => session.fromPartition(`persist:fox-ws-${item.id}`))];
}

const CLEAR_RANGES = Object.freeze({ hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 28 * 86_400_000, all: Infinity });

// Forgets browsing (see forget-browsing.mjs for the scopes) and refreshes everything that lists it.
export async function forgetEverywhere(scope) {
  if ("from" in scope) clearTabArchive();
  const removed = forgetBrowsing({
    historyStore: ctx.historyStore, watchProgress: ctx.watchProgress, recentlyClosed: ctx.recentlyClosed,
    tabManagers: [...ctx.browserWindows].map(win => win.tabManager).filter(Boolean)
  }, scope);
  void ctx.updateJumpList();
  await refreshStartPages({ dropNames: true });
  await ctx.publishBrowserState();
  return removed;
}

async function clearBrowsingData({ range, history, downloads, cookies, cache }) {
  const span = CLEAR_RANGES[range];
  if (!span) throw new Error("Choose a time range.");
  const removed = history ? await forgetEverywhere({ from: Date.now() - span }) : 0;
  if (downloads) ctx.downloadManager.clearFinished();
  for (const target of browsingSessions()) {
    if (cookies) await target.clearStorageData().catch(() => {});
    if (cache) await target.clearCache().catch(() => {});
  }
  await ctx.publishBrowserState();
  return { removed };
}

// Forgets a site: its history, video places, closed tabs, cookies, and stored data in every workspace.
async function forgetSite(host) {
  const clean = String(host ?? "").toLowerCase().replace(/^www\./u, "");
  if (!/^[a-z0-9.-]{1,253}$/u.test(clean) || (!clean.includes(".") && clean !== "localhost")) throw new Error("That isn't a site address.");
  const removed = await forgetEverywhere({ host: clean });
  for (const target of browsingSessions()) {
    const cookies = await target.cookies.get({ domain: clean }).catch(() => []);
    for (const cookie of cookies) {
      const cookieHost = cookie.domain.replace(/^\./u, "");
      await target.cookies.remove(`${cookie.secure ? "https" : "http"}://${cookieHost}${cookie.path}`, cookie.name).catch(() => {});
    }
    for (const origin of [`https://${clean}`, `http://${clean}`, `https://www.${clean}`, `http://www.${clean}`]) {
      await target.clearStorageData({ origin }).catch(() => {});
    }
  }
  return { removed };
}

export function registerHistoryPage() {
  const fromHistory = event => event.sender === historyWindow?.webContents;
  const historyAction = (channel, run) => ipcMain.handle(channel, async (event, input) => {
    if (!fromHistory(event)) return { ok: false, error: "Not permitted." };
    try {
      return { ok: true, ...((await run(input ?? {})) ?? {}) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  historyAction("fox:history:state", () => ({ closed: ctx.tabManager.listClosedTabs(), size: ctx.historyStore.size() }));
  historyAction("fox:history:timeline", ({ query, before }) => ctx.historyStore.timeline({
    query: typeof query === "string" ? query.slice(0, 200) : "",
    before: Number.isFinite(before) ? before : Infinity
  }));
  historyAction("fox:history:open", ({ url, newTab }) => {
    if (typeof url !== "string" || !openBookmarkUrl(url, newTab === true)) throw new Error("That address can't be opened.");
  });
  historyAction("fox:history:remove", async ({ urls }) => ({
    removed: await forgetEverywhere({ urls: Array.isArray(urls) ? urls.filter(url => typeof url === "string").slice(0, 5000) : [] })
  }));
  historyAction("fox:history:forget-site", ({ host }) => forgetSite(host));
  historyAction("fox:history:clear", options => clearBrowsingData({
    range: String(options.range), history: options.history === true, downloads: options.downloads === true,
    cookies: options.cookies === true, cache: options.cache === true
  }));
  historyAction("fox:history:reopen-closed", ({ index }) => {
    if (!ctx.tabManager.reopenClosedAt(Number(index))) throw new Error("That tab can't be reopened.");
    ctx.fox.window.focus?.();
  });
}
