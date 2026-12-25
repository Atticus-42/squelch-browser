// Shortcut labels shown in tooltips and the command bar; keep in sync with the handler below.
export const SHORTCUTS = Object.freeze({
  "command-bar": "Ctrl+K",
  "focus-menu": "Ctrl+Shift+F",
  "new-tab": "Ctrl+T",
  "close-tab": "Ctrl+W",
  "reopen-tab": "Ctrl+Shift+T",
  "next-tab": "Ctrl+Tab",
  "previous-tab": "Ctrl+Shift+Tab",
  "tab-by-number": "Ctrl+1…9",
  "focus-address": "Ctrl+L",
  "focus-address-search": "Ctrl+E",
  back: "Alt+←",
  forward: "Alt+→",
  reload: "Ctrl+R",
  "hard-reload": "Ctrl+Shift+R",
  "stop-loading": "Esc",
  "silence-tabs": "Esc Esc",
  home: "Alt+Home",
  devtools: "F12",
  "view-source": "Ctrl+U",
  print: "Ctrl+P",
  "save-page": "Ctrl+S",
  fullscreen: "F11",
  "move-tab-right": "Ctrl+Shift+PgDn",
  "move-tab-left": "Ctrl+Shift+PgUp",
  "find-next": "Ctrl+G",
  "find-previous": "Ctrl+Shift+G",
  bookmark: "Ctrl+D",
  "bookmarks-manager": "Ctrl+Shift+O",
  "fill-login": "Ctrl+Shift+L",
  history: "Ctrl+H",
  "archived-tabs": "Ctrl+Shift+H",
  translate: "Ctrl+Shift+Y",
  screenshot: "Ctrl+Shift+S",
  "mute-tab": "Ctrl+M",
  "new-window": "Ctrl+N",
  private: "Ctrl+Shift+N",
  "close-window": "Ctrl+Shift+W",
  "toggle-panel": "F4",
  "app-menu": "Alt+F",
  "toggle-sidebar": "Ctrl+Shift+.",
  "clear-data": "Ctrl+Shift+Del",
  "copy-url": "Ctrl+Shift+C",
  "toggle-bookmarks-bar": "Ctrl+Shift+B",
  "toggle-vertical-tabs": "Ctrl+Shift+,",
  "toggle-autohide": "Ctrl+Alt+C",
  settings: "Ctrl+,",
  find: "Ctrl+F",
  downloads: "Ctrl+J",
  reader: "F9",
  // Film mode: typed into a page, F is handled by the page tools (only on a page with a video), never here.
  "film-mode": "F",
  workspace: "Ctrl+Alt+1…9",
  "zoom-in": "Ctrl+=",
  "zoom-out": "Ctrl+-",
  "zoom-reset": "Ctrl+0"
});

// Shortcuts a site may claim for itself, as Chrome allows: Ctrl+K in GitHub or Slack, Ctrl+U
// (underline) in Docs or Gmail, Ctrl+P and Ctrl+S in web apps. Typed into a page, they go to the
// page first, and preload-page-tools.cjs asks Squelch to act only if the page didn't use the key.
// Keep that file's copy of this mapping in step.
export const PAGE_FIRST_COMMANDS = Object.freeze(["command-bar", "find", "bookmark", "history", "downloads", "view-source", "save-page", "print", "find-next", "find-previous"]);

export function pageFirstCommand(input) {
  const key = String(input?.key ?? "").toLowerCase();
  const primary = Boolean(input?.control || input?.meta);
  if (input?.alt) return null;
  if (primary && !input.shift) {
    return { k: "command-bar", f: "find", d: "bookmark", h: "history", j: "downloads", u: "view-source", s: "save-page", p: "print", g: "find-next" }[key] ?? null;
  }
  if (primary && input.shift && key === "g") return "find-previous";
  if (!primary && key === "f3") return input.shift ? "find-previous" : "find-next";
  return null;
}

export function createBrowserShortcutHandler({ tabManager, focusAddress, closeWindow, command = () => {} }) {
  // `fromPage` marks input typed into a web page rather than into the browser UI.
  return (input, { fromPage = false } = {}) => {
    if (input?.type !== "keyDown") return false;
    if (fromPage && pageFirstCommand(input)) return false;
    const key = String(input.key ?? "").toLowerCase();
    const code = String(input.code ?? "");
    const primary = Boolean(input.control || input.meta);
    const plainPrimary = primary && !input.alt && !input.shift;
    const shiftPrimary = primary && !input.alt && input.shift;
    const comma = key === "," || key === "<" || code === "Comma";
    const { activeTabId, tabs = [] } = tabManager.getState();
    const activeTab = tabs.find(tab => tab.id === activeTabId);
    const pageKey = !primary && !input.alt && !input.shift;

    // Ctrl+L, Alt+D, F6 and (as in Chrome) Ctrl+E put the cursor in the address bar.
    if ((plainPrimary && (key === "l" || key === "e")) || (input.alt && !primary && !input.shift && key === "d") || (key === "f6" && !primary && !input.alt)) {
      focusAddress();
      return true;
    }
    if (plainPrimary && key === "t") {
      command("new-tab");
      return true;
    }
    if (shiftPrimary && key === "t") {
      // The same command as the menu: it also brings back a window closed after the last tab was.
      command("reopen-tab");
      return true;
    }
    if (plainPrimary && (key === "w" || key === "f4")) {
      const { tabs } = tabManager.getState();
      if (!activeTabId) return false;
      if (tabs.length === 1) closeWindow();
      else tabManager.closeTab(activeTabId);
      return true;
    }
    // Hard reload: Ctrl+Shift+R, Shift+F5 and Ctrl+F5 bypass the cache.
    if ((shiftPrimary && key === "r") || (key === "f5" && !input.alt && (primary || input.shift))) {
      if (activeTabId) tabManager.hardReload?.(activeTabId);
      return Boolean(activeTabId);
    }
    if ((plainPrimary && key === "r") || (key === "f5" && !input.alt)) {
      if (activeTabId) tabManager.reload(activeTabId);
      return Boolean(activeTabId);
    }
    if (primary && !input.alt && key === "tab") {
      tabManager.cycleTab(input.shift ? -1 : 1);
      return true;
    }
    if (plainPrimary && (key === "pagedown" || key === "pageup")) {
      tabManager.cycleTab(key === "pageup" ? -1 : 1);
      return true;
    }
    if (shiftPrimary && (key === "pagedown" || key === "pageup")) {
      const strip = tabs.filter(tab => tab.workspaceId === activeTab?.workspaceId);
      const index = strip.findIndex(tab => tab.id === activeTabId);
      if (index < 0) return false;
      tabManager.moveTab?.(activeTabId, index + (key === "pageup" ? -1 : 1));
      return true;
    }
    // Esc stops a page that is still loading; otherwise it stays with the page and the UI.
    if (key === "escape" && pageKey && fromPage && activeTab?.loading) {
      tabManager.stop?.(activeTabId);
      return true;
    }
    if (input.alt && !primary && !input.shift && key === "home") {
      if (activeTabId) tabManager.goHome?.(activeTabId);
      return Boolean(activeTabId);
    }
    if (plainPrimary && key === "u") {
      if (activeTabId) command("view-source");
      return Boolean(activeTabId);
    }
    if (primary && input.alt && !input.shift && /^[1-9]$/u.test(key)) {
      command("workspace", Number(key) - 1);
      return true;
    }
    if (plainPrimary && /^[1-9]$/u.test(key)) {
      tabManager.activateIndex?.(key === "9" ? -1 : Number(key) - 1);
      return true;
    }
    const zoom = primary && !input.alt
      ? (["=", "+"].includes(key) || ["Equal", "NumpadAdd"].includes(code) ? 1
        : key === "-" || ["Minus", "NumpadSubtract"].includes(code) ? -1
          : !input.shift && (key === "0" || ["Digit0", "Numpad0"].includes(code)) ? 0 : null)
      : null;
    if (zoom !== null) {
      if (!activeTabId) return false;
      command("zoom", tabManager.zoomTab?.(activeTabId, zoom));
      return true;
    }
    if (input.alt && !primary && !input.shift && ["arrowleft", "left"].includes(key)) {
      if (activeTabId) tabManager.goBack(activeTabId);
      return Boolean(activeTabId);
    }
    if (input.alt && !primary && !input.shift && ["arrowright", "right"].includes(key)) {
      if (activeTabId) tabManager.goForward(activeTabId);
      return Boolean(activeTabId);
    }
    const commands = [
      [plainPrimary && key === "k", "command-bar"],
      [shiftPrimary && key === "a", "command-bar"],
      [(pageKey && (key === "f12")) || (shiftPrimary && (key === "i" || key === "j")), "devtools"],
      [plainPrimary && key === "p", "print"],
      [plainPrimary && key === "s", "save-page"],
      [pageKey && key === "f11", "fullscreen"],
      [(plainPrimary && key === "g") || (pageKey && key === "f3"), "find-next"],
      [(shiftPrimary && key === "g") || (input.shift && !primary && !input.alt && key === "f3"), "find-previous"],
      [shiftPrimary && key === "f", "focus-menu"],
      [plainPrimary && key === "f", "find"],
      [plainPrimary && key === "j", "downloads"],
      [key === "f9" && !primary && !input.alt && !input.shift, "reader"],
      [plainPrimary && key === "d", "bookmark"],
      [shiftPrimary && key === "c", "copy-url"],
      [shiftPrimary && key === "b", "toggle-bookmarks-bar"],
      [shiftPrimary && key === "o", "bookmarks-manager"],
      [shiftPrimary && key === "l", "fill-login"],
      [plainPrimary && key === "h", "history"],
      [shiftPrimary && key === "h", "archived-tabs"],
      [shiftPrimary && key === "y", "translate"],
      [shiftPrimary && key === "s", "screenshot"],
      [plainPrimary && key === "m", "mute-tab"],
      [plainPrimary && key === "n", "new-window"],
      [shiftPrimary && key === "n", "private"],
      [shiftPrimary && key === "w", "close-window"],
      [key === "f4" && !primary && !input.alt && !input.shift, "toggle-panel"],
      [input.alt && !primary && !input.shift && key === "f", "app-menu"],
      [shiftPrimary && (key === "." || key === ">" || code === "Period"), "toggle-sidebar"],
      [shiftPrimary && key === "delete", "clear-data"],
      [shiftPrimary && comma, "toggle-vertical-tabs"],
      [primary && input.alt && !input.shift && (key === "c" || code === "KeyC"), "toggle-autohide"],
      [plainPrimary && comma, "settings"]
    ];
    const match = commands.find(([matched]) => matched);
    if (match) {
      command(match[1]);
      return true;
    }
    return false;
  };
}
