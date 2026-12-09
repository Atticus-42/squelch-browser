// Double Esc to silence: the timing and bookkeeping rules, kept free of Electron so they can be
// tested on their own. features/sound.mjs does the pausing and muting; main.mjs feeds the keys in.

export const DOUBLE_ESCAPE_MS = 400;
export const SILENCE_UNDO_MS = 8000;

// Watches key presses for two plain Escapes in quick succession. Anything else in between (another
// key, a modifier, key auto-repeat from holding Esc down) starts over, and so does an Esc that
// already did something (it exited fullscreen, stopped a load): that press is not half a double.
export function createEscapeTap({ windowMs = DOUBLE_ESCAPE_MS } = {}) {
  let last = -Infinity;
  return {
    // Returns true when this key press completes the double.
    press(input, { consumed = false, now = Date.now() } = {}) {
      if (input?.type !== "keyDown") return false;
      const plain = input.key === "Escape" && !input.isAutoRepeat && !input.control && !input.alt && !input.meta && !input.shift;
      if (!plain || consumed) {
        last = -Infinity;
        return false;
      }
      const double = now - last <= windowMs;
      // A third quick Esc starts a new pair instead of silencing again.
      last = double ? -Infinity : now;
      return double;
    },
    reset() { last = -Infinity; }
  };
}

// Which tabs to mute: the ones making sound right now that are not already muted (a tab you or a
// site rule muted is left alone, so it is not unmuted again later).
export function tabsToMute(tabs) {
  return tabs.filter(tab => tab.audible && !tab.muted).map(tab => tab.id);
}

// results: [{ id, paused (number of media elements paused), muted (muted by this action) }].
// A tab counts as silenced when something in it was paused or it was muted.
export function silencedTabs(results) {
  return results.filter(result => result.paused > 0 || result.muted);
}

export function silenceMessage(count) {
  return `Silenced ${count} ${count === 1 ? "tab" : "tabs"}`;
}

// Tabs muted by a silence stay muted until each is visited. `entries` maps a tab id to
// { away }: false for the tab that was on screen when it was silenced (it has been visited
// already, so only coming back to it counts). Returns the ids to unmute and forgets them.
export function takeVisited(entries, activeTabId, openTabIds = null) {
  const visited = [];
  for (const [id, entry] of entries) {
    if (openTabIds && !openTabIds.has(id)) entries.delete(id);
    else if (id !== activeTabId) entry.away = true;
    else if (entry.away) visited.push(id);
  }
  for (const id of visited) entries.delete(id);
  return visited;
}
