// What Ctrl+Shift+T can bring back besides a tab still listed in its own window: whole windows that
// were closed (with their tabs), and the last tab of a window that went away with it. Kept on disk so
// it still works after Squelch restarts. Private windows are never recorded.
import { readFileSync } from "node:fs";

import { atomicWriteJsonSync } from "./atomic-write.mjs";

export const RECENTLY_CLOSED_LIMIT = 10;

const isWeb = url => typeof url === "string" && /^https?:\/\//iu.test(url);
const cleanTab = tab => ({ url: tab.url, title: typeof tab.title === "string" ? tab.title.slice(0, 160) : "" });

// Keeps only entries that can be opened again: a window with at least one web page, or a web page.
export function cleanEntry(entry) {
  if (!entry || !Number.isFinite(entry.closedAt)) return null;
  if (entry.kind === "tab") return isWeb(entry.url) ? { kind: "tab", closedAt: entry.closedAt, ...cleanTab(entry) } : null;
  if (entry.kind !== "window" || !Array.isArray(entry.session?.tabs)) return null;
  const tabs = entry.session.tabs.filter(tab => isWeb(tab?.url));
  return tabs.length ? { kind: "window", closedAt: entry.closedAt, session: { ...entry.session, tabs } } : null;
}

export function createRecentlyClosed({ filePath, now = Date.now, limit = RECENTLY_CLOSED_LIMIT } = {}) {
  let items = [];
  try {
    const saved = JSON.parse(readFileSync(filePath, "utf8"));
    items = (Array.isArray(saved) ? saved : []).map(cleanEntry).filter(Boolean).slice(-limit);
  } catch { /* nothing saved yet */ }
  const persist = () => {
    if (!filePath) return;
    try {
      // Written straight away: the window being closed may be the last one, and Squelch then quits.
      // Atomic, so a kill during that quit cannot leave a truncated file.
      atomicWriteJsonSync(filePath, items);
    } catch { /* best effort */ }
  };
  return {
    add(entry) {
      const clean = cleanEntry({ ...entry, closedAt: now() });
      if (!clean) return false;
      items.push(clean);
      if (items.length > limit) items = items.slice(-limit);
      persist();
      return true;
    },
    latest: () => items.at(-1) ?? null,
    take() {
      const entry = items.pop() ?? null;
      if (entry) persist();
      return entry;
    },
    clear() {
      items = [];
      persist();
    },
    list: () => items.slice()
  };
}

// Which comes back on Ctrl+Shift+T: the newest of the tab closed in this window and the newest
// window (or window's last tab) closed anywhere. Returns "here", "elsewhere" or null.
export function pickReopen(lastTabHere, lastElsewhere) {
  if (lastElsewhere && (!lastTabHere || lastElsewhere.closedAt > lastTabHere.closedAt)) return "elsewhere";
  return lastTabHere ? "here" : null;
}

// Whether a normal window that is closing goes into the recently-closed list. While any other window
// is open (a Private window counts) Squelch is not quitting, so the saved session is about to be
// overwritten without this window and the entry is the only way back. Only the last window closing
// quits; with session restore on its tabs come back at the next start, and remembering it too would
// open them twice.
export function shouldRememberClosedWindow({ otherWindowsOpen, restoreSession }) {
  return Boolean(otherWindowsOpen) || !restoreSession;
}
