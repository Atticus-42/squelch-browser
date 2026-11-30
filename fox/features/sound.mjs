// Tab sound: muting tabs and sites, and play/pause for whatever is playing.
import { siteFor } from "../memory-saver.mjs";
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

// Tabs for the sound panel: playing, muted while playing, or paused from the panel.
export function soundTabs() {
  return ctx.tabManager.getState().tabs
    .filter(tab => tab.audible || pausedByFox.has(tab.id))
    .map(tab => ({ id: tab.id, title: tab.title, url: tab.url, favicon: tab.favicon, audible: tab.audible, muted: tab.muted, paused: pausedByFox.has(tab.id) && !tab.audible, workspaceId: tab.workspaceId }));
}

export function registerSound() {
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
