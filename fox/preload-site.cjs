const { contextBridge, ipcRenderer } = require("electron");

if (location.protocol === "file:" && location.pathname.endsWith("/fox/ui/focus.html")) {
  contextBridge.exposeInMainWorld("foxFocusPage", Object.freeze({
    details: token => ipcRenderer.invoke("fox:focus:details", String(token).slice(0, 64)),
    allow: token => ipcRenderer.invoke("fox:focus:allow", String(token).slice(0, 64)),
    back: token => ipcRenderer.invoke("fox:focus:back", String(token).slice(0, 64)),
    continue: token => ipcRenderer.invoke("fox:focus:continue", String(token).slice(0, 64))
  }));
}

// Fox's own reader page (a local file) may fetch the article it was opened for; web pages get nothing.
// Fox's own error page may read the details of the failure it shows and accept a certificate.
if (location.protocol === "file:" && location.pathname.endsWith("/fox/ui/error.html")) {
  contextBridge.exposeInMainWorld("foxErrorPage", Object.freeze({
    details: token => ipcRenderer.invoke("fox:error:details", String(token).slice(0, 64)),
    acceptRisk: token => ipcRenderer.invoke("fox:error:accept-risk", String(token).slice(0, 64)),
    startPage: () => ipcRenderer.invoke("fox:error:start-page")
  }));
}

// The QR code window reads the code it was opened for.
if (location.protocol === "file:" && location.pathname.endsWith("/fox/ui/qr.html")) {
  contextBridge.exposeInMainWorld("foxQr", Object.freeze({ details: () => ipcRenderer.invoke("fox:qr:details") }));
}

if (location.protocol === "file:" && location.pathname.endsWith("/fox/ui/reader.html")) {
  contextBridge.exposeInMainWorld("foxReader", Object.freeze({
    load: token => ipcRenderer.invoke("fox:reader:article", String(token).slice(0, 64))
  }));
}

// Fox's fact-check page may read the result it was opened for.
if (location.protocol === "file:" && location.pathname.endsWith("/fox/ui/factcheck.html")) {
  contextBridge.exposeInMainWorld("foxFactCheck", Object.freeze({
    get: token => ipcRenderer.invoke("fox:factcheck:get", String(token).slice(0, 64)),
    retry: token => ipcRenderer.invoke("fox:factcheck:retry", String(token).slice(0, 64)),
    seek: (token, at) => ipcRenderer.invoke("fox:factcheck:seek", { token: String(token).slice(0, 64), at: String(at).slice(0, 10) }),
    settings: () => ipcRenderer.invoke("fox:factcheck:settings")
  }));
}

// The new tab pages' Continue watching row: the x on a card forgets that video's place.
if (location.protocol === "file:" && /\/fox\/ui\/(?:[\w-]+\/)?newtab\.html$/u.test(location.pathname)) {
  contextBridge.exposeInMainWorld("foxNewTab", Object.freeze({
    forgetWatching: url => ipcRenderer.invoke("fox:watch:remove", String(url).slice(0, 4096))
  }));
}

// Squelch's start page: its current data, its own choices, and what to do with a film. (Exactly this page:
// a new tab page in a subfolder has only the bridge above.)
if (location.protocol === "file:" && location.pathname.endsWith("/fox/ui/newtab.html")) {
  contextBridge.exposeInMainWorld("foxStart", Object.freeze({
    data: () => ipcRenderer.invoke("fox:start:data"),
    onChanged: callback => { ipcRenderer.on("fox:start:changed", (_event, dropNames) => callback(dropNames === true)); },
    set: (name, value) => ipcRenderer.invoke("fox:start:set", { name: String(name).slice(0, 20), value }),
    hideViewing: hide => ipcRenderer.invoke("fox:start:hide-viewing", hide === true),
    opening: (url, action) => ipcRenderer.send("fox:start:open", { url: String(url).slice(0, 4096), action: String(action).slice(0, 10) }),
    switchTo: (url, action) => ipcRenderer.invoke("fox:start:switch", { url: String(url).slice(0, 4096), action: String(action).slice(0, 10) })
  }));
}

