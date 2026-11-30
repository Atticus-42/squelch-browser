import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";

// Electron's main-process exports are unavailable in Node's unit test runner.
const electronUrl = "data:text/javascript," + encodeURIComponent(`export const app = {
  getPath: () => "", isReady: () => true, commandLine: { removeSwitch() {}, hasSwitch: () => false }
}; export const clipboard = {}; export const ipcMain = {};`);
const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  return specifier === "electron" ? { url: electronUrl, shortCircuit: true } : nextResolve(specifier, context);
} });
const { attachExtensionApis } = await import("../features/coding-tools-ui.mjs");
const { remoteDebugging } = await import("../remote-debugging.mjs");
hook.deregister();
remoteDebugging().extensionBridges = true;

async function attached(t) {
  const handlers = new Map();
  let url = "https://example.com/";
  let active = false;
  const sent = [];
  const debuggerApi = Object.assign(new EventEmitter(), {
    isAttached: () => active,
    attach: () => { active = true; },
    detach: () => { active = false; },
    sendCommand: async (method, params) => {
      sent.push({ method, params });
      return method === "Page.getNavigationHistory" ? { entries: [
        { id: 1, url: "file:///C:/private.txt" }, { id: 2, url: "https://example.org/" }
      ] } : { result: "ok" };
    }
  });
  const contents = Object.assign(new EventEmitter(), { id: 7, debugger: debuggerApi,
    isDestroyed: () => false, getURL: () => url, stop() {} });
  const extension = { id: "abcdefghijklmnopabcdefghijklmnop", name: "Test" };
  const event = { extension, type: "frame", sender: { getURL: () => "chrome-extension://" + extension.id + "/" } };
  const target = { tabId: 7 };
  attachExtensionApis({ ctx: {
    router: { apiHandler: () => (name, callback) => handlers.set(name, callback), sendEvent() {} },
    store: { tabs: new Set([contents]), getTabById: () => contents }
  } }, { serviceWorkers: new EventEmitter() });
  const call = (name, ...args) => handlers.get("debugger." + name)(event, target, ...args);
  t.after(async () => { if (active) await call("detach"); });
  await call("attach", "1.3");
  return { contents, sent, call, active: () => active, setUrl: value => { url = value; } };
}

test("debugger bridge validates navigation parameters before forwarding commands", async t => {
  const { call, sent } = await attached(t);
  await assert.rejects(call("sendCommand", "Page.navigate", { url: "file:///C:/private.txt" }));
  assert.deepEqual(sent, []);
  assert.deepEqual(await call("sendCommand", "Page.navigate", { url: "https://example.org/" }), { result: "ok" });
});

test("debugger bridge checks the destination of history navigation", async t => {
  const { call, sent } = await attached(t);
  await assert.rejects(call("sendCommand", "Page.navigateToHistoryEntry", { entryId: 1 }));
  assert.ok(!sent.some(command => command.method === "Page.navigateToHistoryEntry"));
  await call("sendCommand", "Page.navigateToHistoryEntry", { entryId: 2 });
  assert.equal(sent.at(-1).method, "Page.navigateToHistoryEntry");
});

for (const name of ["will-frame-navigate", "will-redirect"]) {
  test("debugger bridge blocks restricted " + name + " from evaluated scripts or redirects", async t => {
    const { contents, call } = await attached(t);
    await call("sendCommand", "Runtime.evaluate", { expression: "location.href = 'file:///C:/private.txt'" });
    let prevented = false;
    contents.emit(name, { url: "file:///C:/private.txt", preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
  });
}

test("debugger bridge detaches before a restricted document loads and removes navigation listeners", async t => {
  const { contents, call, active } = await attached(t);
  contents.emit("did-start-navigation", { url: "file:///C:/private.txt", isMainFrame: true });
  assert.equal(active(), false);
  await assert.rejects(call("sendCommand", "Runtime.evaluate", { expression: "document.body.innerText" }));
  for (const name of ["will-frame-navigate", "will-redirect", "did-start-navigation"]) assert.equal(contents.listenerCount(name), 0);
});

test("debugger bridge refuses commands after the attached tab becomes internal", async t => {
  const { call, setUrl } = await attached(t);
  setUrl("chrome://settings/");
  await assert.rejects(call("sendCommand", "Runtime.evaluate", { expression: "document.body.innerText" }));
});

test("debugger bridge keeps ordinary web navigation and evaluation working", async t => {
  const { contents, call, active } = await attached(t);
  let prevented = false;
  contents.emit("will-frame-navigate", { url: "https://example.org/", preventDefault() { prevented = true; } });
  contents.emit("did-start-navigation", { url: "https://example.org/", isMainFrame: true });
  // Embedded frames load as usual (a blob: video player, say).
  contents.emit("will-frame-navigate", { url: "blob:https://example.org/1234", isMainFrame: false, preventDefault() { prevented = true; } });
  contents.emit("did-start-navigation", { url: "blob:https://example.org/1234", isMainFrame: false });
  assert.equal(prevented, false);
  assert.equal(active(), true);
  assert.deepEqual(await call("sendCommand", "Runtime.evaluate", { expression: "document.title" }), { result: "ok" });
  await call("detach");
  for (const name of ["will-frame-navigate", "will-redirect", "did-start-navigation"]) assert.equal(contents.listenerCount(name), 0);
});
