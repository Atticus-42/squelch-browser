// The toast view's only bridge: it receives the toast to draw and reports its size, clicks and hovers.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("foxToast", Object.freeze({
  onRender: listener => { ipcRenderer.on("fox:toast:render", (_event, toast) => listener(toast)); },
  size: (width, height) => ipcRenderer.send("fox:toast:size", { width, height }),
  click: index => ipcRenderer.send("fox:toast:click", index),
  hover: inside => ipcRenderer.send("fox:toast:hover", inside === true)
}));
