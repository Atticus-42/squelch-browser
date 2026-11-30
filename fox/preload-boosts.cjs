const { ipcRenderer, webFrame } = require("electron");

if (/^https?:$/u.test(location.protocol) && window === window.top) {
  let keys = [];
  let pending = Promise.resolve();
  const apply = sheets => {
    // Start insertion synchronously in the preload, before the page's scripts and first paint.
    // Author origin on purpose: sheets inserted as user origin cannot be removed again.
    const insertion = Promise.all([sheets?.look, sheets?.zaps].filter(Boolean)
      .map(css => webFrame.insertCSS(css)));
    pending = pending.then(async () => {
      const next = await insertion;
      const previous = keys;
      keys = next;
      await Promise.all(previous.map(key => webFrame.removeInsertedCSS(key)));
    }).catch(() => {});
  };
  try { apply(ipcRenderer.sendSync("fox:boosts:config")); } catch { /* Keep the page usable. */ }
  ipcRenderer.on("fox:boosts:apply", (_event, sheets) => apply(sheets));
}
