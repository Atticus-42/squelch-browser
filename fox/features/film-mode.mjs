// Film mode, main-process side: the video fills the whole window (F, the toolbar's film button, or the
// command bar), with the page, its ads and Squelch's toolbar and tab strip hidden. It is not OS
// fullscreen (F11 stays separate).
//
// Each frame of a tab reports whether it has a film (preload-page-tools.cjs, film-mode block); this
// keeps those reports per tab, picks the frame (film-mode.mjs), and sends it the request to enter,
// plus a request to each ancestor frame to lift the <iframe> on the way. The window's toolbar is hidden
// with the same mechanism as a page's own fullscreen (win.fox.setPageFullscreen). Esc, F again,
// navigating, switching or closing the tab, the page's own fullscreen, or the video leaving the page
// all leave film mode.
import { randomUUID } from "node:crypto";
import { ipcMain } from "electron";

import { ctx } from "../app-context.mjs";
import { cleanFilmReport, pickFilmFrame } from "../film-mode.mjs";

// webContents id -> Map(frame key -> { frame, available, playing, area })
const reports = new Map();
// webContents id -> { token, win, view, target, chain, shown }
const sessions = new Map();
// Tabs in their own HTML fullscreen: film mode stays out of the way, and must not undo it on leaving.
const htmlFullscreen = new Set();
let publish = () => {};

const keyOf = frame => {
  try { return `${frame.processId}:${frame.routingId}`; } catch { return ""; }
};
const alive = frame => {
  try { return Boolean(frame) && !frame.detached && typeof frame.url === "string"; } catch { return false; }
};
const send = (frame, channel, ...args) => {
  try { if (alive(frame)) frame.send(channel, ...args); } catch { /* the frame went away */ }
};
const enabled = () => ctx.popupSettings().prefs.filmMode !== false;

function ownerOf(contents) {
  for (const win of ctx.browserWindows) {
    if (win.closed) continue;
    const tabId = win.tabManager?.getTabIdForWebContents(contents);
    if (tabId) return { win, tabId };
  }
  return null;
}

function liveReports(contents) {
  const map = reports.get(contents.id);
  if (!map) return [];
  for (const [key, entry] of map) if (!alive(entry.frame)) map.delete(key);
  return [...map].map(([key, entry]) => ({ key, ...entry }));
}

// For the browser state: whether the tab has a film (the toolbar button shows) and is showing it.
export function filmState(contents) {
  if (!contents || contents.isDestroyed()) return null;
  return { available: enabled() && liveReports(contents).some(item => item.available), active: sessions.has(contents.id) };
}

function enter(contents) {
  const owner = ownerOf(contents);
  // Only the tab in front may fill its window.
  if (!owner || owner.win.tabManager.getState().activeTabId !== owner.tabId || htmlFullscreen.has(contents.id)) return false;
  const view = owner.win.tabManager.getTabViews().find(item => item.id === owner.tabId)?.view;
  const key = pickFilmFrame(liveReports(contents));
  const target = key ? reports.get(contents.id).get(key).frame : null;
  if (!view || !target) return false;
  const chain = [];
  for (let frame = target.parent; frame; frame = frame.parent) chain.push(frame);
  const token = `squelch-film:${randomUUID()}`;
  sessions.set(contents.id, { token, win: owner.win, view, target, chain, shown: false });
  for (const frame of chain) send(frame, "fox:film:lift", token);
  send(target, "fox:film:enter", token);
  // Keys now go to the page (after a click on the toolbar button they would go to the toolbar), so Esc
  // and F reach the tab.
  contents.focus();
  return true;
}

export function leaveFilm(contents) {
  const session = contents && sessions.get(contents.id);
  if (!session) return false;
  sessions.delete(contents.id);
  for (const frame of [session.target, ...session.chain]) send(frame, "fox:film:leave", session.token);
  if (session.shown && !htmlFullscreen.has(contents.id)) {
    try { session.win.fox?.setPageFullscreen(null); } catch { /* the window closed */ }
  }
  publish();
  return true;
}

function toggle(contents) {
  if (sessions.has(contents.id)) return leaveFilm(contents);
  return enabled() && enter(contents);
}

// The command (toolbar button, command bar): the active tab of the current window.
export function toggleFilmMode() {
  const contents = ctx.currentWindow?.tabManager.getActiveView()?.webContents;
  if (!contents || contents.isDestroyed()) return false;
  const done = toggle(contents);
  if (!done && enabled()) ctx.toast("No video on this page to show in film mode");
  return done;
}

// Esc typed into a tab in film mode leaves it (called first in the tab's before-input-event).
export function filmEscape(contents, input) {
  return input?.type === "keyDown" && input.key === "Escape" && leaveFilm(contents);
}

// Esc typed while the browser UI has the keys (it is hidden in film mode, but may still have focus).
export function filmEscapeFromUi(win, input) {
  if (input?.type !== "keyDown" || input.key !== "Escape") return false;
  const session = [...sessions].find(([, item]) => item.win === win);
  return Boolean(session) && leaveFilm(session[1].view.webContents);
}

// After any tab change in a window: a film tab that is no longer the active one (switched away, closed,
// moved to another window) leaves film mode.
export function filmTabsChanged(win) {
  for (const [id, session] of [...sessions]) {
    if (session.win !== win) continue;
    const contents = session.view.webContents;
    if (contents.isDestroyed()) {
      sessions.delete(id);
      try { win.fox?.setPageFullscreen(null); } catch { /* the window closed */ }
      continue;
    }
    const tabId = win.tabManager.getTabIdForWebContents(contents);
    if (!tabId || win.tabManager.getState().activeTabId !== tabId) leaveFilm(contents);
  }
}

// Per tab, from wireTabEvents.
export function wireFilmTab(view) {
  const contents = view.webContents;
  const id = contents.id;
  contents.on("enter-html-full-screen", () => {
    htmlFullscreen.add(id);
    leaveFilm(contents);
  });
  contents.on("leave-html-full-screen", () => { htmlFullscreen.delete(id); });
  contents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) leaveFilm(contents);
  });
  contents.on("did-navigate", () => {
    if (reports.delete(id)) publish();
  });
  // A frame on the way to the film loading another page ends it; its old report is gone either way.
  contents.on("did-frame-navigate", (_event, _url, _code, _status, isMainFrame, processId, routingId) => {
    if (isMainFrame) return;
    const key = `${processId}:${routingId}`;
    const session = sessions.get(id);
    if (session && [session.target, ...session.chain].some(frame => keyOf(frame) === key)) leaveFilm(contents);
    if (reports.get(id)?.delete(key)) publish();
  });
  contents.once("destroyed", () => {
    const session = sessions.get(id);
    sessions.delete(id);
    reports.delete(id);
    htmlFullscreen.delete(id);
    if (session?.shown) {
      try { session.win.fox?.setPageFullscreen(null); } catch { /* the window closed */ }
    }
  });
}

export function registerFilmMode({ scheduleStatePublish }) {
  publish = scheduleStatePublish ?? publish;
  // A frame's report on its videos. Only frames of tabs count.
  ipcMain.on("fox:film:videos", (event, state) => {
    const frame = event.senderFrame;
    if (!frame || !ownerOf(event.sender)) return;
    const before = liveReports(event.sender).some(item => item.available);
    if (!reports.has(event.sender.id)) reports.set(event.sender.id, new Map());
    reports.get(event.sender.id).set(keyOf(frame), { frame, ...cleanFilmReport(state) });
    if (before !== liveReports(event.sender).some(item => item.available) || sessions.has(event.sender.id)) publish();
  });
  // F pressed in a frame of a tab: toggles film mode for that tab (leaving always works, even switched off).
  ipcMain.on("fox:film:key", event => {
    if (!event.senderFrame || !ownerOf(event.sender)) return;
    toggle(event.sender);
  });
  // A frame of the film session reports how lifting went; the toolbar is hidden once the video is up.
  ipcMain.on("fox:film:entered", (event, token, ok) => {
    const session = sessions.get(event.sender.id);
    const key = event.senderFrame ? keyOf(event.senderFrame) : "";
    if (!session || token !== session.token || !key || ![session.target, ...session.chain].some(frame => keyOf(frame) === key)) return;
    if (!ok) {
      leaveFilm(event.sender);
      return;
    }
    if (key === keyOf(session.target) && !session.shown) {
      session.shown = true;
      session.win.fox.setPageFullscreen(session.view);
      publish();
    }
  });
  // The page took the video (or its frame) away: leave film mode.
  ipcMain.on("fox:film:ended", (event, token) => {
    const session = sessions.get(event.sender.id);
    if (!session || token !== session.token || !event.senderFrame) return;
    leaveFilm(event.sender);
  });
}
