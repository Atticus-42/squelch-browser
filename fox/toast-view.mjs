// Toasts float in a small view of their own, just below the toolbar at the page's top-right corner,
// so they never cover the tab strip, the address bar or any toolbar button. The browser UI still owns
// each toast: its #toast element keeps the text, the actions and the screen-reader announcement, and
// this view only draws a copy of it and passes clicks and hovers back.
export const TOAST_MARGIN = 10;
// Clear of the page's scrollbar.
export const TOAST_RIGHT = 24;
export const TOAST_MAX_WIDTH = 560;
const TOAST_MAX_HEIGHT = 120;
const MAX_PARTS = 8;
const MAX_TEXT = 200;
// The view is only kept while toasts are recent, so an idle window doesn't hold a renderer for it.
export const TOAST_IDLE_CLOSE_MS = 30_000;
const SAFE_STYLE = /^[\w\s#%(),.\-'"/]{1,160}$/u;

export function toastBounds(area, size) {
  const room = Math.max(0, area.width - TOAST_MARGIN - TOAST_RIGHT);
  const width = Math.max(0, Math.min(Math.round(Number(size?.width) || 0), TOAST_MAX_WIDTH, room));
  const height = Math.max(0, Math.min(Math.round(Number(size?.height) || 0), TOAST_MAX_HEIGHT, Math.max(0, area.height - 2 * TOAST_MARGIN)));
  return { x: area.x + area.width - TOAST_RIGHT - width, y: area.y + TOAST_MARGIN, width, height };
}

// What the browser UI sends: the toast's text and buttons in order, which button has keyboard
// focus, and the colours and font it would have drawn the toast with.
export function sanitizeToast(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || !Array.isArray(snapshot.parts)) return null;
  const parts = snapshot.parts.slice(0, MAX_PARTS)
    .filter(part => part && typeof part.text === "string")
    .map(part => ({ text: part.text.slice(0, MAX_TEXT), button: part.button === true, disabled: part.disabled === true }));
  if (!parts.some(part => part.text.trim())) return null;
  const buttons = parts.filter(part => part.button).length;
  const focused = Number.isInteger(snapshot.focused) && snapshot.focused >= 0 && snapshot.focused < buttons ? snapshot.focused : -1;
  const style = {};
  for (const key of ["background", "color", "font"]) {
    const value = snapshot.style?.[key];
    if (typeof value === "string" && SAFE_STYLE.test(value)) style[key] = value;
  }
  return { parts, focused, style };
}

export function createToastController({ createView, foxWindow, htmlPath, preloadPath, onEvent, focusPage = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let view = null;
  let loaded = false;
  let latest = null;
  let idle = null;
  const alive = () => Boolean(view && !view.webContents.isDestroyed?.());

  function ensureView() {
    if (alive()) return view;
    loaded = false;
    view = createView({ webPreferences: { preload: preloadPath, nodeIntegration: false, contextIsolation: true, sandbox: true } });
    view.setBackgroundColor?.("#00000000");
    const created = view;
    created.webContents.on?.("did-finish-load", () => {
      if (created !== view) return;
      loaded = true;
      if (latest) created.webContents.send("fox:toast:render", latest);
    });
    void created.webContents.loadFile(htmlPath);
    return view;
  }

  function close() {
    clearTimer(idle);
    idle = null;
    foxWindow.attachToastView(null);
    if (alive()) view.webContents.close?.();
    view = null;
    loaded = false;
  }

  return {
    owns: contents => Boolean(contents && alive() && view.webContents === contents),
    show(snapshot) {
      const toast = sanitizeToast(snapshot);
      if (!toast) return this.hide();
      clearTimer(idle);
      idle = null;
      latest = toast;
      const target = ensureView();
      foxWindow.attachToastView(target);
      if (loaded) target.webContents.send("fox:toast:render", toast);
      return true;
    },
    hide() {
      const had = latest !== null;
      latest = null;
      const focused = alive() && view.webContents.isFocused?.();
      foxWindow.attachToastView(null);
      if (focused) focusPage();
      if (alive() && !idle) idle = setTimer(close, TOAST_IDLE_CLOSE_MS);
      return had;
    },
    // Messages from the toast view: its drawn size, a click on its nth button, and the pointer
    // entering or leaving it (a hovered toast stays up, as it did in the toolbar).
    receive(channel, payload) {
      if (!latest) return false;
      if (channel === "fox:toast:size") {
        const width = Number(payload?.width), height = Number(payload?.height);
        if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) return false;
        foxWindow.setToastSize({ width, height });
        return true;
      }
      if (channel === "fox:toast:click") {
        const buttons = latest.parts.filter(part => part.button).length;
        if (!Number.isInteger(payload) || payload < 0 || payload >= buttons) return false;
        onEvent({ type: "click", index: payload });
        return true;
      }
      if (channel === "fox:toast:hover") {
        onEvent({ type: "hover", inside: payload === true });
        return true;
      }
      return false;
    },
    close
  };
}
