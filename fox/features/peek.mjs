import { WebContentsView, ipcMain } from "electron";
import { join } from "node:path";
import { ctx } from "../app-context.mjs";
import { createPeekController, peekUrl } from "../peek.mjs";

export function openPeek(win, url) {
  if (!ctx.peekEnabled || !win || win.closed) return false;
  if (!win.peek) win.peek = createPeekController({
    win, createView: options => new WebContentsView(options),
    preloadPath: join(ctx.here, "preload-site.cjs"),
    onChange: state => {
      if (!win.closed && !win.fox.uiView.webContents.isDestroyed()) win.fox.uiView.webContents.send("fox:peek", state);
    },
    shortcuts: input => { ctx.useWindow(win); return win.shortcuts(input); },
    splitWith: id => { ctx.useWindow(win); return ctx.startSplit(id); }
  });
  const opened = win.peek.open(url);
  if (opened) win.fox.uiView.webContents.focus();
  return opened;
}

export function registerPeek() {
  ipcMain.on("fox:peek:link", (event, input) => {
    // The page waits on this reply, and the first assignment sends it, so set it exactly once.
    event.returnValue = (() => {
      if (!ctx.peekEnabled || !peekUrl(input)) return false;
      const win = [...ctx.browserWindows].find(item => item.peek?.owns(event.sender) || item.tabManager.getActiveView()?.webContents === event.sender);
      if (!win || !/^https?:/u.test(event.senderFrame?.url ?? "")) return false;
      if (win.peek?.owns(event.sender)) {
        void event.sender.loadURL(peekUrl(input)).catch(() => {});
        return true;
      }
      return openPeek(win, input);
    })();
  });
  ipcMain.handle("fox:peek:open", (event, url) => ctx.fromUi(event) && openPeek(ctx.currentWindow, url));
  ipcMain.handle("fox:peek:action", (event, { id, action, reducedMotion } = {}) => {
    if (!ctx.fromUi(event)) return false;
    const peek = ctx.currentWindow?.peek;
    if (!peek || peek.state()?.id !== id) return false;
    if (action === "ready") return peek.ready(id, reducedMotion);
    if (action === "close") return peek.dismiss();
    if (action === "tab" || action === "split") return peek.promote(action === "split");
    if (action === "focus") { peek.focus(); return true; }
    return false;
  });
}
