import { readFileSync } from "node:fs";

import { atomicWriteJsonSync } from "./atomic-write.mjs";

import { GROUP_COLORS, ZOOM_LEVELS } from "./tabs.mjs";
import { normalizeNavigationUrl } from "./url-policy.mjs";

const MAX_TABS = 200;
const WORKSPACE_ID = /^[a-z0-9-]{1,40}$/u;
const MAX_GROUPS = 50;

function cleanHistory(history) {
  if (!Array.isArray(history?.entries) || !Number.isInteger(history.index) || history.index < 0 || history.index >= history.entries.length) return null;
  const entries = [];
  let index = -1;
  history.entries.forEach((entry, position) => {
    if (typeof entry?.url !== "string" || entry.url.length > 2048) return;
    const url = normalizeNavigationUrl(entry.url);
    if (!url || url.href !== entry.url) return;
    if (position === history.index) index = entries.length;
    entries.push({ url: url.href, title: typeof entry.title === "string" ? entry.title.slice(0, 200) : "" });
  });
  // Dropping the current entry would restore a different page; use the tab URL instead.
  if (index < 0) return null;
  const start = Math.max(0, Math.min(index - 10, entries.length - 20));
  const saved = { entries: entries.slice(start, start + 20), index: index - start };
  // Long URLs should not turn a normal session into megabytes of history. Trim the
  // farthest entries first, always retaining the current page and its correct index.
  while (saved.entries.length > 1 && Buffer.byteLength(JSON.stringify(saved)) > 12 * 1024) {
    if (saved.index > saved.entries.length - 1 - saved.index) {
      saved.entries.shift();
      saved.index--;
    } else saved.entries.pop();
  }
  return saved;
}

function cleanGroup(group) {
  return {
    name: typeof group?.name === "string" ? group.name.slice(0, 40) : "",
    color: GROUP_COLORS.includes(group?.color) ? group.color : "grey",
    collapsed: group?.collapsed === true
  };
}

// Keeps only restorable web tabs; new-tab pages and unsafe URLs are dropped.
export function sanitizeSession(value) {
  const tabs = [];
  const remap = new Map();
  let activeIndex = 0;
  const input = Array.isArray(value?.tabs) ? value.tabs.slice(0, MAX_TABS) : [];
  const groups = Array.isArray(value?.groups) ? value.groups.slice(0, MAX_GROUPS).map(cleanGroup) : [];
  input.forEach((tab, index) => {
    if (tab?.workspaceId === "private") return;
    const url = typeof tab?.url === "string" ? normalizeNavigationUrl(tab.url) : null;
    if (!url || url.href !== tab.url) return;
    if (index === value.activeIndex) activeIndex = tabs.length;
    remap.set(index, tabs.length);
    const history = cleanHistory(tab.history);
    tabs.push({
      url: url.href,
      title: typeof tab.title === "string" ? tab.title.slice(0, 160) : "",
      zoom: ZOOM_LEVELS.includes(tab.zoom) ? tab.zoom : 1,
      pinned: tab.pinned === true,
      workspaceId: WORKSPACE_ID.test(tab.workspaceId ?? "") ? tab.workspaceId : "default",
      ...(history ? { history } : {}),
      ...(Number.isFinite(tab.lastUsedAt) && tab.lastUsedAt >= 0 ? { lastUsedAt: tab.lastUsedAt } : {}),
      ...(Number.isInteger(tab.group) && tab.group >= 0 && tab.group < groups.length && tab.pinned !== true ? { group: tab.group } : {})
    });
  });
  const left = remap.get(value?.split?.left);
  const right = remap.get(value?.split?.right);
  const split = Number.isInteger(left) && Number.isInteger(right) && left !== right &&
    tabs[left].workspaceId === tabs[right].workspaceId ? { left, right } : null;
  if (split && Number.isFinite(value.split.ratio) && value.split.ratio >= 0.1 && value.split.ratio <= 0.9) split.ratio = value.split.ratio;
  // Only groups that still have a tab are kept, renumbered in order.
  const usedGroups = [...new Set(tabs.map(tab => tab.group).filter(Number.isInteger))];
  for (const tab of tabs) if (Number.isInteger(tab.group)) tab.group = usedGroups.indexOf(tab.group);
  // Other windows are saved alongside the first one (a session file from before stays valid).
  const extraWindows = Array.isArray(value?.extraWindows)
    ? value.extraWindows.slice(0, 10).map(extra => sanitizeSession({ ...extra, extraWindows: undefined })).filter(extra => extra.tabs.length)
    : [];
  return {
    tabs, activeIndex: Math.min(activeIndex, Math.max(tabs.length - 1, 0)), ...(split ? { split } : {}),
    ...(usedGroups.length ? { groups: usedGroups.map(index => groups[index]) } : {}),
    ...(extraWindows.length ? { extraWindows } : {})
  };
}

// `split` ({ left, right } tab IDs) is saved so both sides of a split reopen together.
export function sessionFromState(state, split = null, historyForTab = () => null) {
  // Private tabs are never written to disk.
  const tabs = (state?.tabs ?? []).filter(tab => tab.workspaceId !== "private");
  const indexOf = id => tabs.findIndex(tab => tab.id === id);
  const groups = state?.groups ?? [];
  const groupIndex = id => groups.findIndex(group => group.id === id);
  return sanitizeSession({
    split: split ? { left: indexOf(split.left), right: indexOf(split.right), ratio: split.ratio } : null,
    groups,
    tabs: tabs.map(tab => ({
      url: tab.url, title: tab.title, zoom: tab.zoom, pinned: tab.pinned, workspaceId: tab.workspaceId,
      lastUsedAt: tab.lastUsedAt,
      history: historyForTab(tab.id),
      ...(tab.groupId ? { group: groupIndex(tab.groupId) } : {})
    })),
    activeIndex: tabs.findIndex(tab => tab.id === state?.activeTabId)
  });
}

// Debounced, atomic session file. flush() writes synchronously so it is safe during shutdown.
export function createSessionStore({ filePath, delayMs = 1000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  if (typeof filePath !== "string" || !filePath) throw new TypeError("A session file path is required");
  let pending = null;
  let timer = null;

  const hasTabs = session => session.tabs.length > 0 || session.extraWindows?.some(extra => extra.tabs.length);
  function read(path) {
    try {
      const value = JSON.parse(readFileSync(path, "utf8"));
      const session = sanitizeSession(value);
      return { session, good: Boolean(hasTabs(session) || (value?.cleared === true && Array.isArray(value.tabs) && value.tabs.length === 0)) };
    } catch { return null; }
  }

  function write(session) {
    const saved = hasTabs(session) ? session : { ...session, cleared: true };
    const previous = read(filePath);
    // A damaged main file must never replace the last good backup.
    if (previous?.good) {
      // Re-sanitize older files as well: backups obey the same privacy rules as new saves.
      const backup = hasTabs(previous.session) ? previous.session : { ...previous.session, cleared: true };
      atomicWriteJsonSync(`${filePath}.bak`, backup);
    }
    // On failure the old session is preserved and the helper removes its own temp file.
    atomicWriteJsonSync(filePath, saved);
  }

  function flush() {
    if (timer) clearTimer(timer);
    timer = null;
    if (!pending) return false;
    const source = pending;
    try {
      let session = source;
      if (typeof source === "function") {
        const built = source();
        // null: there is nothing left to describe, so the saved file stays.
        if (!built) {
          pending = null;
          return false;
        }
        // Keep what was built, so a failed write is retried even after the windows are gone.
        session = pending = sanitizeSession(built);
      }
      write(session);
      if (pending === session) pending = null;
      return true;
    } catch {
      return false;
    }
  }

  return {
    load() {
      const main = read(filePath);
      if (main?.good) return main.session;
      const backup = read(`${filePath}.bak`);
      if (backup && hasTabs(backup.session)) return { ...backup.session, recovered: true };
      return main?.session ?? { tabs: [], activeIndex: 0 };
    },
    // A function is called when the debounce runs, so frequent changes cost nothing until then.
    schedule(session) {
      pending = typeof session === "function" ? session : sanitizeSession(session);
      if (timer) clearTimer(timer);
      timer = setTimer(flush, delayMs);
    },
    pending: () => pending !== null,
    flush
  };
}
