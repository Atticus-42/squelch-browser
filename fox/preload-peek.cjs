const { ipcRenderer } = require("electron");

if (/^https?:$/u.test(location.protocol) && window === window.top) {
  window.addEventListener("click", event => {
    if (!event.isTrusted || event.button !== 0 || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    const link = event.composedPath().find(node => node?.matches?.("a[href], area[href]"));
    if (!link || link.hasAttribute("download")) return;
    let url;
    try { url = new URL(link.href, location.href); } catch { return; }
    if (!/^https?:$/u.test(url.protocol)) return;
    try {
      if (!ipcRenderer.sendSync("fox:peek:link", url.href)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    } catch { /* keep the link working if the window closed */ }
  }, true);
}
