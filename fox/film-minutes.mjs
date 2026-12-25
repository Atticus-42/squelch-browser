// The minutes left shown on the tab of a film that is playing. The page's player reports its place every
// few seconds; the browser window is only told when the whole minutes changed, at most once a minute, and
// nothing runs while no film plays. Any other push of tab state carries the current minutes along for free.
export const MINUTES_EVERY_MS = 60_000;
// A player that stops reporting without saying so (its page crashed or dropped the video) is not playing.
export const MINUTES_STALE_MS = 75_000;

// hidden(): viewing details are hidden. The places are still followed, so the minutes are right the moment
// they are shown again, but none is given out and nothing is pushed.
export function createFilmMinutes({ push, hidden = () => false, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const playing = new Map(); // tab's page id -> { key, minutes, at }
  const shown = new Map(); // page id -> the minutes the window last got
  let lastPush = -Infinity;
  let pushTimer = null;
  let staleTimer = null;

  const minutesOf = id => playing.get(id)?.minutes ?? null;
  const changed = () => !hidden() && [...new Set([...playing.keys(), ...shown.keys()])].some(id => minutesOf(id) !== (shown.get(id) ?? null));
  const show = (id, minutes) => { if (minutes === null) shown.delete(id); else shown.set(id, minutes); };

  function deliver() {
    lastPush = now();
    for (const id of new Set([...playing.keys(), ...shown.keys()])) show(id, minutesOf(id));
    push();
  }
  function settle() {
    if (pushTimer !== null || !changed()) return;
    const wait = lastPush + MINUTES_EVERY_MS - now();
    if (wait <= 0) return deliver();
    pushTimer = setTimer(() => {
      pushTimer = null;
      if (changed()) deliver();
    }, wait);
    pushTimer?.unref?.();
  }
  // One timer, only while something plays: it drops the players that went quiet.
  function watchStale() {
    if (staleTimer !== null) clearTimer(staleTimer);
    staleTimer = null;
    if (!playing.size) return;
    const oldest = Math.min(...[...playing.values()].map(item => item.at));
    staleTimer = setTimer(() => {
      staleTimer = null;
      for (const [id, item] of playing) if (now() - item.at >= MINUTES_STALE_MS) playing.delete(id);
      watchStale();
      settle();
    }, Math.max(0, oldest + MINUTES_STALE_MS - now()));
    staleTimer?.unref?.();
  }

  return {
    // left: seconds; null when the film is paused, over or unknown.
    report(id, key, left) {
      if (key && Number.isFinite(left) && left >= 0) playing.set(id, { key, minutes: Math.floor(left / 60), at: now() });
      else if (!playing.delete(id)) return;
      watchStale();
      settle();
    },
    // What to show for this page now, or null. `key` is the page the tab is on: a film left behind is over.
    minutesFor(id, key) {
      if (playing.has(id) && playing.get(id).key !== key) {
        playing.delete(id);
        watchStale();
      }
      const minutes = hidden() ? null : minutesOf(id);
      show(id, minutes);
      return minutes;
    }
  };
}
