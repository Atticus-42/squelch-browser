import { siteOf } from "./content-blocker.mjs";

export const SLEEP_AFTER_MINUTES = Object.freeze([5, 15, 30, 60, 120, 360, 720]);
export const DEFAULT_SLEEP_MINUTES = 60;

function siteFor(url) {
  try {
    const parsed = new URL(url);
    return /^https?:$/u.test(parsed.protocol) ? siteOf(parsed.hostname) : "";
  } catch {
    return "";
  }
}

// Background tabs idle for `minutes` go to sleep, except ones people rely on staying live:
// the tab on screen, both sides of a split, pinned tabs, tabs playing sound, pages still
// loading, and sites the person chose to keep awake.
export function pickTabsToSleep({ tabs, activeTabId, split, now, minutes, neverSleep = [], isAudible = () => false }) {
  const idleMs = (SLEEP_AFTER_MINUTES.includes(minutes) ? minutes : DEFAULT_SLEEP_MINUTES) * 60_000;
  const keepAwake = new Set(neverSleep);
  return tabs.filter(tab => {
    if (tab.id === activeTabId || tab.pinned || tab.sleeping || tab.loading) return false;
    if (split && (split.left === tab.id || split.right === tab.id)) return false;
    const site = siteFor(tab.url);
    if (!site || keepAwake.has(site)) return false;
    if (!Number.isFinite(tab.hiddenAt) || now - tab.hiddenAt < idleMs) return false;
    return !isAudible(tab.id);
  }).map(tab => tab.id);
}

// The same rules across every browser window. Each window keeps its own on-screen tab and split, so
// a tab shown in one window never protects (or exposes) a tab in another.
// windows: [{ id, tabs, activeTabId, split }] -> [{ windowId, tabId }]
export function pickTabsToSleepInWindows({ windows, ...rules }) {
  return (windows ?? []).flatMap(win =>
    pickTabsToSleep({ ...rules, tabs: win.tabs ?? [], activeTabId: win.activeTabId, split: win.split ?? null })
      .map(tabId => ({ windowId: win.id, tabId })));
}

export { siteFor };

// Sleeping reloads the page, so a tab whose check (the tab-archive safety probe) found unfinished
// typing, an edited document or a picture-in-picture video stays awake: a reload would lose the draft
// or stop the video. A page that didn't answer the check still sleeps, so one slow page can't keep
// memory saver from working.
export function shouldStayAwake(safety) {
  if (!safety?.safetyKnown) return false;
  return safety.unsavedInput === true || safety.pictureInPicture === true;
}
