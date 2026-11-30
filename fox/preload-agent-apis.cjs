// Experimental (Settings > Developer): chrome.debugger for extensions that declare the "debugger"
// permission, in their service worker and their pages. Registered on extension sessions before
// electron-chrome-extensions' own preload, which freezes `chrome` after adding its APIs.
// Calls go through that library's "crx-msg" router; features/coding-tools-ui.mjs answers them.
const { contextBridge, ipcRenderer } = require("electron");

const isExtensionContext = process.type === "service-worker" || globalThis.location?.protocol === "chrome-extension:";

const bridge = {
  invoke: (extensionId, name, args) => ipcRenderer.invoke("crx-msg", extensionId, name, ...args).catch(error => {
    // "Error invoking remote method 'crx-msg': Error: <message>" -> "<message>"
    throw new Error(String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, ""));
  }),
  listen: (extensionId, name, callback) => {
    ipcRenderer.on(`crx-${name}`, (_event, ...args) => callback(...args));
    ipcRenderer.send("crx-add-listener", extensionId, name);
  }
};

function installDebuggerApi(bridge) {
  const chrome = globalThis.chrome;
  const id = chrome?.runtime?.id;
  const permissions = (id && chrome.runtime.getManifest?.()?.permissions) || [];
  if (!permissions.includes("debugger") || chrome.debugger) return;
  const withLastError = (message, callback) => {
    const runtime = chrome.runtime;
    try {
      Object.defineProperty(runtime, "lastError", { value: { message }, configurable: true });
    } catch { /* read-only runtime: the callback still runs */ }
    try {
      callback();
    } finally {
      try { Object.defineProperty(runtime, "lastError", { value: undefined, configurable: true }); } catch { /* as above */ }
    }
  };
  // Promise style when no callback is given, callback style (with runtime.lastError) when one is.
  const call = (name, args, callback) => {
    const result = bridge.invoke(id, name, args);
    if (typeof callback !== "function") return result;
    result.then(value => callback(value), error => withLastError(error.message, () => callback()));
    return undefined;
  };
  const event = name => {
    const listeners = new Set();
    let listening = false;
    return {
      addListener(listener) {
        listeners.add(listener);
        if (!listening) {
          listening = true;
          bridge.listen(id, name, (...args) => { for (const item of [...listeners]) item(...args); });
        }
      },
      removeListener: listener => { listeners.delete(listener); },
      hasListener: listener => listeners.has(listener),
      hasListeners: () => listeners.size > 0
    };
  };
  const lastArg = args => (typeof args.at(-1) === "function" ? args.pop() : undefined);
  chrome.debugger = {
    attach: (target, requiredVersion, ...rest) => call("debugger.attach", [target, requiredVersion], lastArg(rest)),
    detach: (target, ...rest) => call("debugger.detach", [target], lastArg(rest)),
    sendCommand: (target, method, ...rest) => {
      const callback = lastArg(rest);
      return call("debugger.sendCommand", [target, method, rest[0] ?? {}], callback);
    },
    getTargets: callback => call("debugger.getTargets", [], callback),
    onEvent: event("debugger.onEvent"),
    onDetach: event("debugger.onDetach")
  };
}

if (isExtensionContext) {
  try {
    if (process.contextIsolated) contextBridge.executeInMainWorld({ func: installDebuggerApi, args: [bridge] });
    else installDebuggerApi(bridge);
  } catch (error) {
    console.error("Squelch couldn't add chrome.debugger:", error);
  }
}
