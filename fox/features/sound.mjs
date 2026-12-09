// Tab sound: muting tabs and sites, and play/pause for whatever is playing.
import { siteFor } from "../memory-saver.mjs";
import { silencedTabs, SILENCE_UNDO_MS, tabsToMute, takeVisited } from "../silence.mjs";
import { contentsOfTab } from "./translation.mjs";
import { ipcMain } from "electron";

import { ctx } from "../app-context.mjs";

/* Sound: muting tabs and sites, and play/pause for whatever is playing */
const siteMutedTabs = new Set();

export const pausedByFox = new Map();

export async function applySiteMute(tabId, url) {
  const site = siteFor(url);
  const muted = (await ctx.settingsStore.load()).mutedSites ?? [];
  const tab = ctx.tabManager.getState().tabs.find(item => item.id === tabId);
  if (!tab) return;
  if (site && muted.includes(site)) {
    if (!tab.muted) ctx.tabManager.muteTab(tabId, true);
    siteMutedTabs.add(tabId);
  } else if (siteMutedTabs.has(tabId)) {
    // Leaving a muted site un-mutes the tab again, unless you muted it yourself.
    siteMutedTabs.delete(tabId);
    ctx.tabManager.muteTab(tabId, false);
  }
}

export async function toggleSiteMute(tabId) {
  const tab = ctx.tabManager.getState().tabs.find(item => item.id === tabId);
  const site = siteFor(tab?.url);
  if (!site) return false;
  const settings = await ctx.settingsStore.load();
  const list = settings.mutedSites ?? [];
  const muting = !list.includes(site);
  await ctx.settingsStore.save({ ...settings, mutedSites: muting ? [...list, site].slice(-500) : list.filter(item => item !== site) });
  for (const other of ctx.tabManager.getState().tabs) {
    if (siteFor(other.url) !== site) continue;
    ctx.tabManager.muteTab(other.id, muting);
    if (muting) siteMutedTabs.add(other.id);
    else siteMutedTabs.delete(other.id);
  }
  ctx.toast(muting ? `${site} is muted in every tab` : `${site} can play sound again`);
  return true;
}

export function toggleMute(tabId) {
  const tab = ctx.tabManager.getState().tabs.find(item => item.id === tabId);
  if (!tab) return false;
  siteMutedTabs.delete(tabId);
  return ctx.tabManager.muteTab(tabId, !tab.muted);
}

// Pauses whatever plays in the page, or resumes what Squelch paused (or the first started video).
const PLAY_PAUSE_SCRIPT = `(() => {
  const media = [...document.querySelectorAll("video, audio")];
  const playing = media.filter(item => !item.paused && !item.ended);
  if (playing.length) {
    playing.forEach(item => item.pause());
    return "paused";
  }
  const target = media.find(item => item.currentTime > 0 && !item.ended) ?? media[0];
  if (!target) return "none";
  target.play().catch(() => {});
  return "playing";
})()`;

async function playPause(tabId) {
  const contents = contentsOfTab(tabId);
  if (!contents) return null;
  const result = await contents.executeJavaScriptInIsolatedWorld(1008, [{ code: PLAY_PAUSE_SCRIPT }], true).catch(() => "none");
  if (result === "paused") pausedByFox.set(tabId, Date.now());
  else pausedByFox.delete(tabId);
  await ctx.publishBrowserState();
  return result;
}

// Double Esc: pauses every playing video or audio element in the window's tabs and mutes the tabs that
// were making sound until each is visited. The elements it paused are remembered (in the page's
// isolated world) so Undo can resume exactly those and nothing the person had paused themselves.
const SILENCE_SCRIPT = `(() => {
  const playing = [...document.querySelectorAll("video, audio")].filter(item => !item.paused && !item.ended);
  playing.forEach(item => item.pause());
  window.__foxSilenced = playing;
  return playing.length;
})()`;
const RESUME_SCRIPT = `(() => {
  const paused = window.__foxSilenced ?? [];
  window.__foxSilenced = [];
  paused.forEach(item => item.play().catch(() => {}));
  return paused.length;
})()`;
const SILENCE_WORLD = 1008;
// Tabs a silence muted, per window, waiting to be visited; and the one silence Undo can still reverse.
const mutedUntilVisited = new WeakMap();
let lastSilence = null;

const pageOf = (win, tabId) => {
  const contents = win.tabManager.getTabViews().find(item => item.id === tabId)?.view.webContents;
  return contents && !contents.isDestroyed() ? contents : null;
};

export async function silenceWindow(win) {
  const state = win.tabManager.getState();
  const muting = new Set(tabsToMute(state.tabs));
  const results = await Promise.all(state.tabs.map(async tab => {
    const contents = tab.sleeping || tab.pending ? null : pageOf(win, tab.id);
    const paused = contents ? Number(await contents.executeJavaScriptInIsolatedWorld(SILENCE_WORLD, [{ code: SILENCE_SCRIPT }], true).catch(() => 0)) || 0 : 0;
    return { id: tab.id, paused, muted: muting.has(tab.id) };
  }));
  const done = silencedTabs(results);
  if (!done.length) return { count: 0 };
  const waiting = mutedUntilVisited.get(win) ?? new Map();
  mutedUntilVisited.set(win, waiting);
  for (const item of done) {
    if (item.paused) pausedByFox.set(item.id, Date.now());
    if (!item.muted) continue;
    waiting.set(item.id, { away: item.id !== state.activeTabId });
    win.tabManager.muteTab(item.id, true);
  }
  if (lastSilence) clearTimeout(lastSilence.timer);
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const timer = setTimeout(() => { if (lastSilence?.token === token) lastSilence = null; }, SILENCE_UNDO_MS);
  timer.unref?.();
  lastSilence = { token, win, items: done, timer };
  await ctx.publishBrowserState();
  return { count: done.length, token };
}

export async function undoSilence(token) {
  const last = lastSilence;
  if (!last || last.token !== token) return { ok: false };
  clearTimeout(last.timer);
  lastSilence = null;
  const waiting = mutedUntilVisited.get(last.win);
  for (const item of last.items) {
    if (item.muted) {
      waiting?.delete(item.id);
      last.win.tabManager.muteTab(item.id, false);
    }
    if (item.paused) {
      pausedByFox.delete(item.id);
      const contents = pageOf(last.win, item.id);
      if (contents) await contents.executeJavaScriptInIsolatedWorld(SILENCE_WORLD, [{ code: RESUME_SCRIPT }], true).catch(() => {});
    }
  }
  await ctx.publishBrowserState();
  return { ok: true, count: last.items.length };
}

// Called whenever a window's tabs change: visiting a silenced tab lets it make sound again.
export function releaseVisitedTabs(win) {
  const waiting = mutedUntilVisited.get(win);
  if (!waiting?.size) return;
  const { activeTabId, tabs } = win.tabManager.getState();
  for (const id of takeVisited(waiting, activeTabId, new Set(tabs.map(tab => tab.id)))) win.tabManager.muteTab(id, false);
}

// Tabs for the sound panel: playing, muted while playing, or paused from the panel.
export function soundTabs() {
  return ctx.tabManager.getState().tabs
    .filter(tab => tab.audible || pausedByFox.has(tab.id))
    .map(tab => ({ id: tab.id, title: tab.title, url: tab.url, favicon: tab.favicon, audible: tab.audible, muted: tab.muted, paused: pausedByFox.has(tab.id) && !tab.audible, workspaceId: tab.workspaceId }));
}

export function registerSound() {
  // Only a browser window's own toolbar may silence (or un-silence) that window's tabs.
  ipcMain.handle("fox:silence:run", event => {
    const win = [...ctx.browserWindows].find(item => item.fox.uiView.webContents === event.sender);
    return win ? silenceWindow(win) : { count: 0 };
  });
  ipcMain.handle("fox:silence:undo", (event, token) => {
    const win = [...ctx.browserWindows].find(item => item.fox.uiView.webContents === event.sender);
    return win && typeof token === "string" ? undoSilence(token) : { ok: false };
  });
  ipcMain.handle("fox:sound:mute", (event, tabId) => ctx.fromUi(event) && typeof tabId === "string" && toggleMute(tabId));
  ipcMain.handle("fox:sound:play-pause", (event, tabId) => (ctx.fromUi(event) && typeof tabId === "string" ? playPause(tabId) : null));
  ipcMain.handle("fox:sound:show", (event, tabId) => {
    if (!ctx.fromUi(event) || typeof tabId !== "string") return false;
    const tab = ctx.tabManager.getState().tabs.find(item => item.id === tabId);
    if (!tab) return false;
    if (tab.workspaceId !== ctx.tabManager.getActiveWorkspace()) ctx.tabManager.switchWorkspace(tab.workspaceId);
    return ctx.tabManager.activateTab(tabId);
  });
}
