import { normalizeNavigationUrl } from "./url-policy.mjs";

export const PEEK_HEADER = 44;

export function peekUrl(input) {
  return normalizeNavigationUrl(input)?.href ?? null;
}

export function peekBounds(area) {
  const width = Math.max(0, Math.round(area.width * 0.82));
  const height = Math.max(0, Math.round(area.height * 0.82));
  const card = {
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2), width, height
  };
  return { card, page: { x: card.x, y: card.y + Math.min(PEEK_HEADER, height), width, height: Math.max(0, height - PEEK_HEADER) } };
}

// Shortcuts that act on "the page" mean the preview while it is open, never the tab behind it:
// "print" prints the preview, "close" (Ctrl+W, Ctrl+F4) closes the preview, and "ignore" swallows page
// commands a preview doesn't offer (save, find, view source, bookmark, zoom). null: the window handles it.
export function peekPageShortcut(input) {
  if (input?.type !== "keyDown" || input.alt) return null;
  const key = String(input.key ?? "").toLowerCase();
  const primary = Boolean(input.control || input.meta);
  if (!primary) return key === "f3" ? "ignore" : null;
  if (!input.shift && key === "p") return "print";
  if (!input.shift && (key === "w" || key === "f4")) return "close";
  if (!input.shift && ["s", "f", "g", "u", "d"].includes(key)) return "ignore";
  if (input.shift && key === "g") return "ignore";
  if (["=", "+", "-", "_", "0"].includes(key)) return "ignore";
  return null;
}

// Owns one window's transient page. Electron objects are supplied by the feature wrapper.
export function createPeekController({ win, createView, preloadPath, onChange, shortcuts = () => false, splitWith = () => false }) {
  let current = null;
  let sequence = 0;
  let closeTimer = null;
  const state = () => current ? {
    id: current.id, sourceId: current.sourceId, url: current.view.webContents.getURL() || current.url,
    title: current.view.webContents.getTitle() || current.url, favicon: current.favicon,
    bounds: current.bounds, closing: current.closing, snapshot: current.snapshot
  } : null;
  const publish = () => onChange(state());

  function release() {
    if (!current) return null;
    clearTimeout(closeTimer);
    const item = current;
    current = null;
    for (const [name, listener] of item.listeners) item.view.webContents.removeListener(name, listener);
    win.fox.attachPeekView(null);
    item.view.setVisible?.(true);
    return item;
  }

  function close({ refocus = false } = {}) {
    const item = release();
    if (!item) return false;
    if (!item.view.webContents.isDestroyed()) item.view.webContents.close();
    publish();
    if (refocus && !win.closed) win.tabManager.getActiveView()?.webContents.focus();
    return true;
  }

  async function dismiss() {
    const item = current;
    if (!item || item.closing) return false;
    item.closing = true;
    if (item.reducedMotion) return close({ refocus: true });
    try { item.snapshot = (await item.view.webContents.capturePage?.())?.toDataURL() ?? ""; } catch { /* a page may be navigating */ }
    if (current !== item) return false;
    item.view.setVisible?.(false);
    publish();
    closeTimer = setTimeout(() => close({ refocus: true }), 160);
    return true;
  }

  function open(input) {
    const url = peekUrl(input);
    const source = win.tabManager.getActiveView();
    const { activeTabId, activeWorkspace } = win.tabManager.getState();
    if (!url || !source || !activeTabId || win.closed) return false;
    close();
    const view = createView({ webPreferences: {
      session: source.webContents.session, preload: preloadPath,
      nodeIntegration: false, contextIsolation: true, sandbox: true
    } });
    const item = { id: ++sequence, sourceId: activeTabId, workspace: activeWorkspace, view, url, favicon: "", bounds: null, listeners: [], closing: false, snapshot: "", reducedMotion: false };
    current = item;
    const contents = view.webContents;
    const on = (name, listener) => { contents.on(name, listener); item.listeners.push([name, listener]); };
    const navigate = destination => {
      const safe = peekUrl(destination);
      if (safe && current === item) void Promise.resolve(contents.loadURL(safe)).catch(() => {});
    };
    contents.setWindowOpenHandler(details => { navigate(details.url); return { action: "deny" }; });
    for (const name of ["will-navigate", "will-redirect"]) on(name, (event, destination) => {
      if (!peekUrl(destination)) event.preventDefault();
    });
    for (const name of ["did-navigate", "did-navigate-in-page", "page-title-updated"]) on(name, publish);
    on("page-favicon-updated", (_event, icons) => {
      item.favicon = (icons ?? []).find(icon => typeof icon === "string" && icon.length <= 4096 && /^(https?:\/\/|data:image\/)/iu.test(icon)) ?? "";
      publish();
    });
    on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") return;
      if (input.key === "Escape") { event.preventDefault(); void dismiss(); return; }
      if (input.key === "F6") {
        event.preventDefault(); win.fox.uiView.webContents.focus(); publish(); return;
      }
      if (input.alt && !input.control && !input.meta && ["ArrowLeft", "ArrowRight"].includes(input.key)) {
        event.preventDefault();
        const history = contents.navigationHistory;
        if (input.key === "ArrowLeft" && history?.canGoBack()) history.goBack();
        if (input.key === "ArrowRight" && history?.canGoForward()) history.goForward();
        return;
      }
      if ((input.control || input.meta) && !input.alt && input.key.toLowerCase() === "r") {
        event.preventDefault(); contents.reload(); return;
      }
      const own = peekPageShortcut(input);
      if (own) {
        event.preventDefault();
        if (own === "print") contents.print?.();
        else if (own === "close") void dismiss();
        return;
      }
      if (shortcuts(input)) event.preventDefault();
    });
    on("destroyed", () => { if (current === item) { release(); publish(); } });
    view.setVisible?.(false);
    win.fox.attachPeekView(view, bounds => { if (current === item) { item.bounds = bounds; publish(); } });
    navigate(url);
    publish();
    return true;
  }

  function ready(id, reducedMotion = false) {
    if (!current || current.id !== id || current.closing) return false;
    current.reducedMotion = reducedMotion === true;
    current.view.setVisible?.(true);
    return true;
  }

  function promote(inSplit = false) {
    const item = release();
    if (!item) return false;
    const url = item.view.webContents.getURL() || item.url;
    const id = win.tabManager.createTab(url, {
      existingView: item.view, openerId: item.sourceId, workspaceId: item.workspace, background: inSplit
    });
    // Page-activation hooks may have selected the new tab; split pairs it with the page it came from.
    if (inSplit) { win.tabManager.activateTab(item.sourceId); splitWith(id); }
    publish();
    return id;
  }

  function reconcile() {
    const next = win.tabManager.getState();
    if (current && (next.activeTabId !== current.sourceId || next.activeWorkspace !== current.workspace)) close();
  }

  return { open, close, dismiss, ready, promote, reconcile, state,
    owns: contents => current?.view.webContents === contents,
    focus: () => current?.view.webContents.focus(),
    contents: () => current?.view.webContents ?? null
  };
}
