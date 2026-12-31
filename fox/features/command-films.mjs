// Unfinished films in the command bar: what the bar is told, and opening one. The bar's page decides which
// rows to show (ui/film-rows.mjs); the places themselves live in watch-progress.mjs.
import { ipcMain } from "electron";

import { ctx } from "../app-context.mjs";
import { progressKey } from "../film-key.mjs";
import { createOpenChoices } from "../start-page.mjs";
import { withFilmCovers } from "../ui/film-cover.mjs";
import { PRIVATE_WORKSPACE } from "../tabs.mjs";

const choices = createOpenChoices();

// "Resume at 42:17" was already the answer, so the film's page doesn't ask again.
export const withBarChoice = (saved, url, fits) => {
  const open = choices.take(progressKey(url), fits);
  return open ? { ...saved, open } : saved;
};

// Never in a private window, while viewing details are hidden, or with resuming switched off.
function mayList(win) {
  if (!ctx.watchProgress || !win || win.isPrivate || win.tabManager.getActiveWorkspace() === PRIVATE_WORKSPACE) return false;
  const prefs = ctx.uiPrefs(ctx.settingsStore.get());
  return !prefs.hideViewing && prefs.resumeVideos;
}

// The tab a film is open in: this window's first, then any other normal window's.
function openTab(key, wins) {
  for (const win of wins) {
    if (win.isPrivate || win.closed) continue;
    const tab = win.tabManager?.getState().tabs.find(item => item.url && item.workspaceId !== PRIVATE_WORKSPACE && progressKey(item.url) === key);
    if (tab) return { win, id: tab.id };
  }
  return null;
}

export function registerCommandFilms() {
  ipcMain.handle("fox:films:list", event => {
    if (!ctx.fromUi(event) || !mayList(ctx.currentWindow)) return [];
    const elsewhere = new Set();
    for (const win of ctx.browserWindows) {
      if (win === ctx.currentWindow || win.isPrivate || win.closed) continue;
      for (const tab of win.tabManager?.getState().tabs ?? []) if (tab.url && tab.workspaceId !== PRIVATE_WORKSPACE) elsewhere.add(progressKey(tab.url));
    }
    return withFilmCovers(ctx.watchProgress.recent(Infinity).map(({ url, title, position, duration }) =>
      ({ url, title, position, duration, ...(elsewhere.has(url) ? { elsewhere: true } : {}) })));
  });
  ipcMain.handle("fox:films:open", async (event, url) => {
    if (!ctx.fromUi(event) || typeof url !== "string" || url.length > 4096) return false;
    const key = progressKey(url);
    const win = ctx.currentWindow;
    // The row may be older than a change of settings: what can't be listed now can't be opened either.
    if (!key || !mayList(win)) return false;
    // Looked up now, not when the row was drawn: the tab may have opened or closed since.
    const found = openTab(key, [win, ...[...ctx.browserWindows].filter(item => item !== win)]);
    let ok;
    if (found) {
      ok = found.win.tabManager.activateTab(found.id);
      if (ok && found.win !== win) {
        const { window } = found.win.fox;
        if (window.isMinimized()) window.restore();
        window.focus();
      }
    } else {
      if (ctx.watchProgress?.get(key)) choices.set(key, "resume");
      ok = win.tabManager.navigate(win.tabManager.getState().activeTabId, key);
    }
    await ctx.publishBrowserState();
    return ok;
  });
}
