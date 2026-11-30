// Per-tab auto-refresh: a tab reloads itself every so often until switched off.

export const AUTO_REFRESH_CHOICES = Object.freeze([30, 60, 300, 900]);

export function refreshLabel(seconds) {
  if (!seconds) return "Off";
  return seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

export const validRefreshSeconds = value => value === 0 || AUTO_REFRESH_CHOICES.includes(value);

// `check(id)` says what a tick should do: "gone" (the tab closed: stop), true (reload now) or false (skip this time).
export function createAutoRefresher({ check, reload, onChange = () => {}, setTimer = setInterval, clearTimer = clearInterval }) {
  const timers = new Map();
  const seconds = new Map();
  function stop(id) {
    if (!timers.has(id)) return false;
    clearTimer(timers.get(id));
    timers.delete(id);
    seconds.delete(id);
    onChange(id, 0);
    return true;
  }
  function start(id, value) {
    if (!validRefreshSeconds(value)) return false;
    if (!value) { stop(id); return true; }
    if (timers.has(id)) { clearTimer(timers.get(id)); timers.delete(id); }
    const timer = setTimer(() => {
      const verdict = check(id);
      if (verdict === "gone") stop(id);
      else if (verdict) reload(id);
    }, value * 1000);
    timer?.unref?.();
    timers.set(id, timer);
    seconds.set(id, value);
    onChange(id, value);
    return true;
  }
  return { start, stop, seconds: id => seconds.get(id) ?? 0, stopAll: () => { for (const id of [...timers.keys()]) stop(id); } };
}
