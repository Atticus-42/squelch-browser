// Settings > Developer: "Let coding tools control Squelch" (remote debugging, see
// remote-debugging.mjs), its toolbar badge, and — experimental — the extension APIs browser-agent
// extensions need: native messaging (chrome.runtime.connectNative / sendNativeMessage) and
// chrome.debugger. Both need a restart to change, like Chrome's own command-line switches.
//
// electron-chrome-extensions 4.9 ships a basic native messaging that only reads Chrome's registry
// keys, assumes one message per stdout chunk and counts characters, not bytes; Squelch replaces its
// handlers (the renderer side, the Port object, stays the library's). chrome.debugger is new: a
// preload (preload-agent-apis.cjs) adds it for extensions with the "debugger" permission, and calls
// arrive through the library's router.
import { app, clipboard, ipcMain } from "electron";
import { execFile, spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkHostManifest, createMessageReader, debugUrl, debuggerCommandAllowed, debuggerTabId, debuggerUrlAllowed, developerSettings,
  encodeMessage, extensionOrigin, hostCommand, parseRegDefault, registryLookups, setupSnippets, validHostName, validPort
} from "../coding-tools.mjs";
import { confirmRemoteDebugging, remoteDebugging } from "../remote-debugging.mjs";
import { ctx } from "../app-context.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OFF_MESSAGE = "Extensions that talk to desktop apps are off in Squelch (Settings > Developer).";

/* Settings */

async function developerState() {
  const saved = developerSettings(await ctx.settingsStore.load());
  const running = remoteDebugging();
  const port = running.codingTools ? running.port : saved.port;
  return {
    settings: saved,
    running: { codingTools: running.codingTools, port: running.port, status: running.status, error: running.error, extensionBridges: running.extensionBridges },
    needsRestart: saved.codingTools !== running.codingTools || (saved.codingTools && saved.port !== running.port) || saved.extensionBridges !== running.extensionBridges,
    url: debugUrl(port),
    snippets: setupSnippets(port)
  };
}

async function setDeveloper(input) {
  const settings = await ctx.settingsStore.load();
  const current = developerSettings(settings);
  const next = { ...current };
  if (typeof input.codingTools === "boolean") next.codingTools = input.codingTools;
  if (typeof input.extensionBridges === "boolean") next.extensionBridges = input.extensionBridges;
  if (input.port !== undefined) {
    if (!validPort(input.port)) throw new Error("Pick a port from 1024 to 65535.");
    next.port = Number(input.port);
  }
  await ctx.settingsStore.save({ ...settings, developer: next });
  return developerState();
}

/* Toolbar badge and the "is debugging this browser" bar */

const attachments = new Map(); // `${extensionId}:${contentsId}` -> attachment

export function codingToolsState() {
  const running = remoteDebugging();
  const debuggers = {};
  for (const item of attachments.values()) {
    const tabId = ctx.tabManager?.getTabIdForWebContents(item.contents);
    if (tabId) (debuggers[tabId] ??= []).push(item.extension.name);
  }
  return { remoteControl: running.codingTools && running.status !== "failed", port: running.port, debuggers };
}

const publish = () => { void ctx.publishBrowserState?.(); };

/* Keeping an extension's service worker alive while it has a host or debugger open (as Chrome does). */

function keepAlive(sender) {
  if (typeof sender?.startTask !== "function") return () => {};
  try {
    const task = sender.startTask();
    return () => { try { task.end(); } catch { /* the worker already stopped */ } };
  } catch {
    return () => {};
  }
}

function senderIsExtension(event) {
  const url = event.type === "frame" ? event.sender?.getURL?.() : event.sender?.scope;
  return Boolean(event.extension) && String(url ?? "").startsWith(extensionOrigin(event.extension.id));
}

function requireOn(event) {
  if (!remoteDebugging().extensionBridges) throw new Error(OFF_MESSAGE);
  if (!senderIsExtension(event)) throw new Error("Only an extension's own pages and service worker can use this.");
}

/* Native messaging */

const regExe = () => join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe");

function regQuery(key, view) {
  return new Promise(resolve => {
    execFile(regExe(), ["query", key, "/ve", ...(view ? [`/reg:${view}`] : [])], { windowsHide: true, timeout: 5000 }, (error, stdout) => {
      resolve(error ? null : parseRegDefault(stdout, process.env));
    });
  });
}

// Where the host's manifest is. FOX_NATIVE_MESSAGING_HOSTS (a folder of <name>.json files)
// replaces the registry, for tests.
export async function findHostManifest(name) {
  if (!validHostName(name)) return null;
  const folder = process.env.FOX_NATIVE_MESSAGING_HOSTS;
  if (folder) return join(folder, `${name}.json`);
  if (process.platform !== "win32") return null;
  const found = await Promise.all(registryLookups(name).map(([hive, key, view]) => regQuery(`${hive}\\${key}`, view)));
  return found.find(Boolean) ?? null;
}

const hosts = new Set();

// Starts a host for an extension. Messages from it go to onMessage; onClose(reason) runs once.
async function startHost({ name, extensionId, onMessage, onClose }) {
  const manifestPath = await findHostManifest(name);
  if (!manifestPath) throw new Error("Specified native messaging host not found.");
  let manifest;
  try {
    manifest = JSON.parse((await readFile(manifestPath, "utf8")).replace(/^\uFEFF/u, ""));
  } catch {
    throw new Error("Specified native messaging host not found.");
  }
  const checked = checkHostManifest(manifest, { name, extensionId, manifestPath });
  if (!checked.ok) throw new Error(checked.error);
  if (!(await stat(checked.path).catch(() => null))?.isFile()) throw new Error("Specified native messaging host not found.");
  const { command, args, verbatim } = hostCommand(checked.path, extensionId, { comspec: process.env.ComSpec || "cmd.exe" });
  const child = spawn(command, args, { cwd: dirname(checked.path), windowsHide: true, windowsVerbatimArguments: verbatim, stdio: ["pipe", "pipe", "pipe"] });
  let closed = false;
  const host = {
    send(message) {
      if (closed) return;
      child.stdin.write(encodeMessage(message));
    },
    close(reason = "") {
      if (closed) return;
      closed = true;
      hosts.delete(host);
      try { child.kill(); } catch { /* already gone */ }
      onClose?.(reason);
    }
  };
  hosts.add(host);
  child.stdout.on("data", createMessageReader({
    onMessage: message => { if (!closed) onMessage(message); },
    onError: error => host.close(error.message)
  }));
  child.stderr.on("data", () => {}); // Chrome shows a host's stderr in its log only.
  child.stdin.on("error", () => host.close("Error when communicating with the native messaging host."));
  child.on("error", () => host.close("Failed to start native messaging host."));
  child.on("exit", () => host.close("Native host has exited."));
  return host;
}

function overrideNativeMessaging(handle, ses) {
  const ports = new Map(); // connection id -> { host, pending, close, versionId }
  const portChannel = id => `crx-native-msg-${id}`;
  const workerStatus = new Map(); // version id -> running status
  const waiting = new Map(); // version id -> [resolve]
  const whenRunning = versionId => (workerStatus.get(versionId) === "starting"
    ? new Promise(resolve => {
      waiting.set(versionId, [...(waiting.get(versionId) ?? []), resolve]);
      setTimeout(resolve, 10_000).unref?.();
    })
    : Promise.resolve());
  ses.serviceWorkers.on("running-status-changed", ({ runningStatus, versionId }) => {
    workerStatus.set(versionId, runningStatus);
    if (runningStatus !== "starting") {
      for (const resolve of waiting.get(versionId) ?? []) resolve();
      waiting.delete(versionId);
    }
  });
  handle("runtime.connectNative", async (event, connectionId, application) => {
    if (typeof connectionId !== "string" || !/^[\w-]{8,64}$/u.test(connectionId) || ports.has(connectionId)) return;
    const { sender } = event;
    const channel = portChannel(connectionId);
    const port = { host: null, pending: [], versionId: event.type === "service-worker" ? sender.versionId : null };
    // The library's Port posts on this channel straight away; until the host is up, messages wait.
    const fromExtension = (_ipcEvent, message) => {
      if (port.host) port.host.send(message);
      else if (port.pending.length < 1000) port.pending.push(message);
    };
    // A service worker drops messages sent while it's still starting (its first script run, when
    // extensions usually connect), so they wait until it runs; then() callbacks keep their order.
    const running = port.versionId === null ? null : whenRunning(port.versionId);
    const toExtension = (...args) => {
      if (!running) return sender.send(...args);
      void running.then(() => { try { sender.send(...args); } catch { /* stopped */ } });
    };
    let release = () => {};
    port.close = () => {
      if (ports.get(connectionId) !== port) return;
      ports.delete(connectionId);
      sender.ipc?.off?.(channel, fromExtension);
      release();
      port.host?.close();
      try { toExtension(`${channel}-disconnect`); } catch { /* the page or worker is gone */ }
    };
    ports.set(connectionId, port);
    try {
      requireOn(event);
      sender.ipc.on(channel, fromExtension);
      release = keepAlive(event.type === "service-worker" ? sender : null);
      if (event.type === "frame") sender.once?.("destroyed", port.close);
      const host = await startHost({
        name: String(application ?? ""), extensionId: event.extension.id,
        onMessage: message => { try { toExtension(channel, message); } catch { port.close(); } },
        onClose: reason => {
          if (reason) console.warn(`Native messaging (${application}): ${reason}`);
          port.close();
        }
      });
      if (ports.get(connectionId) !== port) return host.close();
      port.host = host;
      for (const message of port.pending.splice(0)) host.send(message);
    } catch (error) {
      console.warn(`Native messaging (${application}): ${error.message}`);
      port.close();
    }
  }, { permission: "nativeMessaging" });
  handle("runtime.disconnectNative", (_event, connectionId) => { ports.get(connectionId)?.close(); }, { permission: "nativeMessaging" });
  handle("runtime.sendNativeMessage", async (event, application, message) => {
    requireOn(event);
    const release = keepAlive(event.type === "service-worker" ? event.sender : null);
    let host = null;
    try {
      return await new Promise((resolve, reject) => {
        startHost({
          name: String(application ?? ""), extensionId: event.extension.id,
          onMessage: reply => { resolve(reply); host?.close(); },
          onClose: reason => reject(new Error(reason || "Native host has exited."))
        }).then(started => { host = started; started.send(message); }, reject);
      });
    } finally {
      host?.close();
      release();
    }
  }, { permission: "nativeMessaging" });
  // A service worker that stops loses its ports, like Chrome's.
  ses.serviceWorkers.on("running-status-changed", ({ runningStatus, versionId }) => {
    if (runningStatus !== "stopped") return;
    for (const port of [...ports.values()]) if (port.versionId === versionId) port.close();
  });
}

/* chrome.debugger */

const keyOf = (extensionId, contents) => `${extensionId}:${contents.id}`;

function detachAttachment(item, reason) {
  if (!attachments.has(item.key)) return;
  attachments.delete(item.key);
  item.contents.debugger.off("message", item.onMessage);
  item.contents.debugger.off("detach", item.onDetach);
  item.contents.off("will-frame-navigate", item.onNavigation);
  item.contents.off("will-redirect", item.onNavigation);
  item.contents.off("did-start-navigation", item.onNavigationStarted);
  item.release();
  if (reason !== null && !item.contents.isDestroyed()) {
    try { item.contents.debugger.detach(); } catch { /* already detached */ }
  }
  if (reason) item.router.sendEvent(item.extension.id, "debugger.onDetach", { tabId: item.tabId }, reason);
  publish();
}

// The bar's Cancel button: detach every extension debugging that tab.
export function cancelDebugging(foxTabId) {
  let cancelled = 0;
  for (const item of [...attachments.values()]) {
    if (ctx.tabManager?.getTabIdForWebContents(item.contents) === foxTabId) {
      detachAttachment(item, "canceled_by_user");
      cancelled++;
    }
  }
  return cancelled;
}

function addDebugger(handle, router, store) {
  const tabFor = target => {
    const tabId = debuggerTabId(target);
    if (tabId === null) throw new Error("Squelch supports debugging tabs only: pass { tabId }.");
    const contents = store.getTabById(tabId);
    if (!contents || contents.isDestroyed()) throw new Error(`No tab with given id ${tabId}.`);
    return { tabId, contents };
  };
  handle("debugger.attach", async (event, target, requiredVersion) => {
    requireOn(event);
    const { tabId, contents } = tabFor(target);
    const key = keyOf(event.extension.id, contents);
    if (attachments.has(key) || contents.debugger.isAttached()) throw new Error(`Another debugger is already attached to the tab with id: ${tabId}.`);
    const url = contents.getURL();
    if (!debuggerUrlAllowed(url)) throw new Error(`Cannot access contents of url "${url}".`);
    contents.debugger.attach(typeof requiredVersion === "string" && requiredVersion ? requiredVersion : undefined);
    const item = {
      key, tabId, contents, router, extension: event.extension,
      release: keepAlive(event.type === "service-worker" ? event.sender : null),
      onMessage: (_event, method, params) => router.sendEvent(event.extension.id, "debugger.onEvent", { tabId }, method, params ?? {}),
      onDetach: (_event, reason) => detachAttachment(item, String(reason).includes("closed") ? "target_closed" : "canceled_by_user"),
      // Evaluated JavaScript can navigate without sending Page.navigate.
      // Only the page itself counts: embedded frames (blob: players, srcdoc widgets) load as usual.
      onNavigation: (event, destination) => {
        if (event.isMainFrame === false) return;
        if (!debuggerUrlAllowed(event.url ?? destination)) event.preventDefault();
      },
      onNavigationStarted: (event, destination) => {
        if (event.isMainFrame === false || debuggerUrlAllowed(event.url ?? destination)) return;
        // Direct API navigation may skip the cancellable navigation events.
        contents.stop();
        detachAttachment(item, "canceled_by_user");
      }
    };
    contents.debugger.on("message", item.onMessage);
    contents.debugger.on("detach", item.onDetach);
    contents.on("will-frame-navigate", item.onNavigation);
    contents.on("will-redirect", item.onNavigation);
    contents.on("did-start-navigation", item.onNavigationStarted);
    contents.once("destroyed", () => detachAttachment(item, null));
    attachments.set(key, item);
    publish();
  }, { permission: "debugger" });
  handle("debugger.detach", async (event, target) => {
    requireOn(event);
    const { tabId, contents } = tabFor(target);
    const item = attachments.get(keyOf(event.extension.id, contents));
    if (!item) throw new Error(`Debugger is not attached to the tab with id: ${tabId}.`);
    detachAttachment(item, "");
  }, { permission: "debugger" });
  handle("debugger.sendCommand", async (event, target, method, params) => {
    requireOn(event);
    const { tabId, contents } = tabFor(target);
    if (!attachments.has(keyOf(event.extension.id, contents))) throw new Error(`Debugger is not attached to the tab with id: ${tabId}.`);
    const commandParams = params && typeof params === "object" ? params : {};
    if (!debuggerCommandAllowed(method, commandParams)) throw new Error(`Squelch doesn't let extensions use ${String(method)}.`);
    if (method === "Page.navigateToHistoryEntry") {
      const history = await contents.debugger.sendCommand("Page.getNavigationHistory");
      const entry = history.entries?.find(entry => entry.id === commandParams.entryId);
      if (!debuggerUrlAllowed(entry?.url)) throw new Error("Cannot navigate to that history entry.");
    }
    if (!attachments.has(keyOf(event.extension.id, contents)) || !debuggerUrlAllowed(contents.getURL())) {
      throw new Error("Cannot access this tab's contents.");
    }
    return contents.debugger.sendCommand(method, commandParams);
  }, { permission: "debugger" });
  handle("debugger.getTargets", async event => {
    requireOn(event);
    return [...store.tabs].filter(contents => !contents.isDestroyed()).map(contents => ({
      id: String(contents.id), tabId: contents.id, type: "page", title: contents.getTitle(), url: contents.getURL(),
      attached: contents.debugger.isAttached()
    }));
  }, { permission: "debugger" });
}

/* Hooks for extensions-ui.mjs */

// Before electron-chrome-extensions is set up on a session, so this preload runs before the
// library's (which freezes `chrome`).
export function prepareExtensionSession(ses) {
  if (!remoteDebugging().extensionBridges || typeof ses.registerPreloadScript !== "function") return;
  const filePath = join(here, "..", "preload-agent-apis.cjs");
  ses.registerPreloadScript({ id: "fox-agent-apis-frame", type: "frame", filePath });
  ses.registerPreloadScript({ id: "fox-agent-apis-worker", type: "service-worker", filePath });
}

export function attachExtensionApis(extensions, ses) {
  const router = extensions?.ctx?.router;
  const store = extensions?.ctx?.store;
  if (!router || !store) {
    console.error("Squelch's extension APIs couldn't attach: electron-chrome-extensions changed.");
    return;
  }
  const handle = router.apiHandler();
  overrideNativeMessaging(handle, ses);
  addDebugger(handle, router, store);
}

/* Setup */

export function registerCodingTools() {
  ctx.loginSetting("fox:settings:developer:get", () => developerState());
  ctx.loginSetting("fox:settings:developer:set", input => setDeveloper(input));
  ctx.loginSetting("fox:settings:developer:copy", input => {
    clipboard.writeText(String(input.text ?? "").slice(0, 4000));
    return {};
  });
  ipcMain.handle("fox:coding-tools:cancel-debugger", (event, tabId) => (ctx.fromUi(event) ? cancelDebugging(tabId) : 0));
  void confirmRemoteDebugging().then(publish);
  app.on("before-quit", () => { for (const host of [...hosts]) host.close(); });
}

