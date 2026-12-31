// The start page's side in the main process: what it is told, and what it may ask for. The page is
// ui/newtab.html; its data travels in the address of a fresh new tab (main.mjs newTabPageUrl), and an
// open page asks here for the current data whenever something it shows has changed.
import { ipcMain, webContents as allWebContents } from "electron";

import { ctx } from "../app-context.mjs";
import { isFromPage } from "../ipc-guard.mjs";
import { createOpenChoices, favouritesOf, siteRoots, startPageOf, validStartPage, withStartChoice } from "../start-page.mjs";
import { PRIVATE_WORKSPACE } from "../tabs.mjs";
import { pageAddress } from "../url-policy.mjs";
import { progressKey } from "../watch-progress.mjs";

const choices = createOpenChoices();

// The film's place, for its own page, with what the person pressed on the start page (if anything).
export const withOpenChoice = (saved, url, fits) => {
  const open = choices.take(progressKey(url), fits);
  return open ? { ...saved, open } : saved;
};

// Which films are already open in a normal tab, so the page can offer that tab instead of a second copy.
function openTabs() {
  const open = new Map();
  for (const win of ctx.browserWindows ?? []) {
    if (win.isPrivate || win.closed) continue;
    for (const tab of win.tabManager?.getState().tabs ?? []) {
      const key = tab.url && tab.workspaceId !== PRIVATE_WORKSPACE ? progressKey(tab.url) : null;
      if (key && !open.has(key)) open.set(key, { win, id: tab.id });
    }
  }
  return open;
}

// Everything the address of a new tab carries besides the search engine.
export function startPageData({ recent, films, continueWatching }) {
  const settings = ctx.settingsStore.get();
  const hidden = settings.ui?.hideViewing === true;
  const favourites = favouritesOf(settings.bookmarks);
  const open = hidden || !films.length ? null : openTabs();
  return {
    recent: hidden ? siteRoots(recent) : recent,
    favourites: hidden ? siteRoots(favourites) : favourites,
    watching: hidden || !continueWatching ? [] : films.map(film => (open.has(film.url) ? { ...film, open: true } : film)),
    viewing: hidden ? "hidden" : continueWatching ? "shown" : "off",
    start: startPageOf(settings)
  };
}

// The start page for a page that is already open, such as one that shows an error. A private one, a link preview
// included, gets the page that names no site from normal history.
export const startPageFor = async contents =>
  (ctx.isPrivatePage(contents) ? ctx.newTabPageFor(PRIVATE_WORKSPACE) : ctx.newTabPageUrl());

export async function setStartPage(name, value) {
  if (!validStartPage(name, value)) return false;
  await ctx.settingsStore.update("startPage", startPage => ({ ...startPageOf({ startPage }), [name]: value }));
  return true;
}

const isAt = (contents, page) => !contents.isDestroyed() && pageAddress(contents.getURL()) === pageAddress(page);

// Every open start page asks for its data again. An edition's own page can't be told, so with `dropNames`
// (viewing details hidden, a film forgotten, history cleared) it starts again with an address that names
// only what may still show, and its older addresses leave Back and Forward. `asker`: the page that
// removed the film itself, which only needs the new address.
export async function refreshStartPages({ dropNames = false, asker = null } = {}) {
  // First of all, so that no page still shows the name while the new address is worked out.
  for (const contents of allWebContents.getAllWebContents()) if (isAt(contents, ctx.startPageUrl())) contents.send("fox:start:changed", dropNames && contents !== asker);
  const url = await ctx.newTabPageUrl();
  ctx.newTabUrl = url;
  const own = ctx.ownNewTabPage();
  if (own && dropNames) {
    for (const win of ctx.browserWindows ?? []) if (!win.closed) win.tabManager?.forgetHistory(address => pageAddress(address) === pageAddress(own));
  }
  for (const contents of allWebContents.getAllWebContents()) {
    if (own && dropNames && isAt(contents, own) && !ctx.isPrivatePage(contents)) {
      const hash = JSON.stringify(new URL(url).hash);
      const start = contents === asker ? `history.replaceState(null, "", ${hash})` : `location.replace(${hash}); location.reload()`;
      void contents.executeJavaScript(`${start}; 1`).catch(() => {});
    }
  }
}

export function registerStartPage() {
  const fromStartPage = event => isFromPage(event, ctx.startPageUrl());
  const isPrivate = event => ctx.isPrivatePage(event.sender);
  ipcMain.handle("fox:start:data", async event => {
    if (!fromStartPage(event)) return null;
    const url = await ctx.newTabPageUrl();
    return new URL(isPrivate(event) ? ctx.newTabPageFor(PRIVATE_WORKSPACE) : url).hash;
  });
  ipcMain.handle("fox:start:set", (event, { name, value } = {}) => {
    if (!fromStartPage(event) || isPrivate(event)) return false;
    return setStartPage(String(name), value);
  });
  ipcMain.handle("fox:start:hide-viewing", async (event, hide) => {
    if (!fromStartPage(event) || isPrivate(event)) return false;
    return (await ctx.setUiPref("hideViewing", hide === true)).ok;
  });
  // Sent just before the page follows the film's link.
  ipcMain.on("fox:start:open", (event, { url, action } = {}) => {
    if (fromStartPage(event) && !isPrivate(event) && ctx.watchProgress?.get(url)) choices.set(progressKey(url), action);
  });
  ipcMain.handle("fox:start:switch", async (event, { url, action } = {}) => {
    if (!fromStartPage(event) || isPrivate(event)) return false;
    const key = progressKey(url);
    const found = openTabs().get(key);
    if (!found) return false;
    // Start over, for a film that was opened elsewhere after the page was drawn: its page loads again and
    // finds the choice, as it would in a new tab. A tab that was asleep loads by being shown.
    const { tabManager } = found.win;
    const again = action === "over" && ctx.watchProgress?.get(key) && choices.set(key, "over");
    const awake = tabManager.getTabViews().some(tab => tab.id === found.id);
    if (!tabManager.activateTab(found.id)) return false;
    if (again && awake) tabManager.reload(found.id);
    if (found.win !== ctx.currentWindow) {
      const { window } = found.win.fox;
      if (window.isMinimized()) window.restore();
      window.focus();
    }
    await ctx.publishBrowserState();
    return true;
  });

  ctx.loginSetting("fox:settings:start-page", async ({ template }) => {
    if (template === "own" ? !ctx.ownNewTabPage() : !validStartPage("template", template)) throw new Error("That start page isn't available.");
    await ctx.settingsStore.update("startPage", startPage => withStartChoice(startPage, template));
    await ctx.publishBrowserState();
  });

  // A choice made in Settings, on another start page or by sync shows on every open start page at once.
  // Hiding matters most: a page in the background must not keep a film's name.
  ctx.settingsStore.subscribe((next, prev, keys) => {
    if (!keys.some(key => ["startPage", "ui", "bookmarks", "search"].includes(key))) return;
    // After the settings caches in main.mjs, which hear about the same write.
    queueMicrotask(() => void refreshStartPages({ dropNames: next.ui?.hideViewing === true && prev?.ui?.hideViewing !== true }));
  });
}
