// Small timer helpers so background work only costs something while it is needed.

// Runs `close` after `ms` without a touch(). The timer is unref'd, so it never keeps the app alive.
// Used to drop a hidden helper window that is only needed in bursts.
export function createIdleCloser({ ms, close, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let handle = null;
  const cancel = () => {
    if (handle !== null) clearTimer(handle);
    handle = null;
  };
  return {
    touch() {
      cancel();
      handle = setTimer(() => { handle = null; close(); }, ms);
      handle?.unref?.();
    },
    cancel,
    get pending() { return handle !== null; }
  };
}

// An interval that only runs between start() and stop(); both are safe to repeat.
export function createSwitchedInterval(fn, ms, { setTimer = setInterval, clearTimer = clearInterval } = {}) {
  let handle = null;
  return {
    start() {
      if (handle !== null) return;
      handle = setTimer(fn, ms);
      handle?.unref?.();
    },
    stop() {
      if (handle === null) return;
      clearTimer(handle);
      handle = null;
    },
    get running() { return handle !== null; }
  };
}
