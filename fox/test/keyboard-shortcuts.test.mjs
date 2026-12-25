import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserShortcutHandler } from "../keyboard-shortcuts.mjs";

function setup({ tabCount = 2 } = {}) {
  const calls = [];
  const activeTabId = "active";
  const tabManager = {
    getState: () => ({ activeTabId, tabs: Array.from({ length: tabCount }, (_, index) => ({ id: index ? "active" : "other" })) }),
    createTab: () => calls.push("new-tab"),
    closeTab: id => calls.push(`close:${id}`),
    cycleTab: direction => calls.push(`cycle:${direction}`),
    goBack: id => calls.push(`back:${id}`),
    goForward: id => calls.push(`forward:${id}`),
    reload: id => calls.push(`reload:${id}`),
    reopenClosedTab: () => calls.push("reopen"),
    activateIndex: index => calls.push(`index:${index}`),
    zoomTab: (id, direction) => { calls.push(`zoom:${id}:${direction}`); return 1.1; }
  };
  const handle = createBrowserShortcutHandler({
    tabManager,
    focusAddress: () => calls.push("focus-address"),
    closeWindow: () => calls.push("close-window"),
    command: (name, value) => calls.push(value === undefined ? `command:${name}` : `command:${name}:${value}`)
  });
  return { calls, handle };
}

test("handles common Chrome navigation, tab, and reload shortcuts", () => {
  const { calls, handle } = setup();

  for (const input of [
    { key: "l", control: true },
    { key: "e", control: true },
    { key: "t", control: true },
    { key: "w", control: true },
    { key: "r", control: true },
    { key: "ArrowLeft", alt: true },
    { key: "ArrowRight", alt: true },
    { key: "Tab", control: true },
    { key: "Tab", control: true, shift: true }
  ]) {
    assert.equal(handle({ type: "keyDown", ...input }), true, `${input.key} should be handled`);
  }

  assert.deepEqual(calls, [
    "focus-address", "focus-address", "command:new-tab", "close:active", "reload:active",
    "back:active", "forward:active", "cycle:1", "cycle:-1"
  ]);
});

test("closing the last tab closes Squelch instead of leaving an empty window", () => {
  const { calls, handle } = setup({ tabCount: 1 });

  assert.equal(handle({ type: "keyDown", key: "w", control: true }), true);
  assert.deepEqual(calls, ["close-window"]);
});

test("does not consume ordinary editing shortcuts or key-up events", () => {
  const { calls, handle } = setup();

  assert.equal(handle({ type: "keyDown", key: "c", control: true }), false);
  assert.equal(handle({ type: "keyDown", key: "v", control: true }), false);
  assert.equal(handle({ type: "keyDown", key: "z", control: true }), false);
  assert.equal(handle({ type: "keyUp", key: "l", control: true }), false);
  assert.deepEqual(calls, []);
});

test("handles reopen, tab-number, address, and command-bar shortcuts", () => {
  const { calls, handle } = setup();

  for (const input of [
    { key: "T", control: true, shift: true },
    { key: "1", control: true },
    { key: "9", control: true },
    { key: "d", alt: true },
    { key: "F6" },
    { key: "F5" },
    { key: "k", control: true },
    { key: "d", control: true },
    { key: "C", control: true, shift: true },
    { key: "B", control: true, shift: true },
    { key: "<", code: "Comma", control: true, shift: true },
    { key: ",", code: "Comma", control: true }
  ]) {
    assert.equal(handle({ type: "keyDown", ...input }), true, `${input.key} should be handled`);
  }

  assert.deepEqual(calls, [
    "command:reopen-tab", "index:0", "index:-1", "focus-address", "focus-address", "reload:active",
    "command:command-bar", "command:bookmark", "command:copy-url", "command:toggle-bookmarks-bar",
    "command:toggle-vertical-tabs", "command:settings"
  ]);
});

test("handles find and zoom shortcuts on the main keyboard and numpad", () => {
  const { calls, handle } = setup();
  for (const input of [
    { key: "f", control: true },
    { key: "j", control: true },
    { key: "=", code: "Equal", control: true },
    { key: "+", code: "Equal", control: true, shift: true },
    { key: "+", code: "NumpadAdd", control: true },
    { key: "-", code: "Minus", control: true },
    { key: "0", code: "Digit0", control: true }
  ]) {
    assert.equal(handle({ type: "keyDown", ...input }), true, `${input.key} should be handled`);
  }
  assert.deepEqual(calls, [
    "command:find", "command:downloads",
    "zoom:active:1", "command:zoom:1.1", "zoom:active:1", "command:zoom:1.1", "zoom:active:1", "command:zoom:1.1",
    "zoom:active:-1", "command:zoom:1.1", "zoom:active:0", "command:zoom:1.1"
  ]);
});

test("switches workspaces with Ctrl+Alt+number without touching tab numbers", () => {
  const { calls, handle } = setup();
  assert.equal(handle({ type: "keyDown", key: "2", control: true, alt: true }), true);
  assert.equal(handle({ type: "keyDown", key: "2", control: true }), true);
  assert.deepEqual(calls, ["command:workspace:1", "index:1"]);
});


function setupExtra({ loading = false } = {}) {
  const calls = [];
  const tabManager = {
    getState: () => ({
      activeTabId: "b",
      tabs: [{ id: "a", workspaceId: "w" }, { id: "b", workspaceId: "w", loading }, { id: "c", workspaceId: "w" }]
    }),
    closeTab: id => calls.push(`close:${id}`),
    cycleTab: direction => calls.push(`cycle:${direction}`),
    moveTab: (id, index) => calls.push(`move:${id}:${index}`),
    reload: id => calls.push(`reload:${id}`),
    hardReload: id => calls.push(`hard:${id}`),
    stop: id => calls.push(`stop:${id}`),
    goHome: id => calls.push(`home:${id}`),
    viewSource: id => calls.push(`source:${id}`)
  };
  const handle = createBrowserShortcutHandler({
    tabManager,
    focusAddress: () => calls.push("focus-address"),
    closeWindow: () => calls.push("close-window"),
    command: name => calls.push(`command:${name}`)
  });
  return { calls, handle };
}

test("handles developer, page and window shortcuts", () => {
  const { calls, handle } = setupExtra();
  for (const input of [
    { key: "F12" }, { key: "I", control: true, shift: true }, { key: "J", control: true, shift: true },
    { key: "u", control: true }, { key: "p", control: true }, { key: "s", control: true },
    { key: "F11" }, { key: "Home", alt: true }, { key: "A", control: true, shift: true }
  ]) {
    assert.equal(handle({ type: "keyDown", ...input }), true, `${input.key} should be handled`);
  }
  assert.deepEqual(calls, [
    "command:devtools", "command:devtools", "command:devtools", "command:view-source", "command:print",
    "command:save-page", "command:fullscreen", "home:b", "command:command-bar"
  ]);
});

test("handles tab switching, moving and closing with Page keys and Ctrl+F4", () => {
  const { calls, handle } = setupExtra();
  for (const input of [
    { key: "PageDown", control: true }, { key: "PageUp", control: true },
    { key: "PageDown", control: true, shift: true }, { key: "PageUp", control: true, shift: true },
    { key: "F4", control: true }
  ]) {
    assert.equal(handle({ type: "keyDown", ...input }), true);
  }
  assert.deepEqual(calls, ["cycle:1", "cycle:-1", "move:b:2", "move:b:0", "close:b"]);
  assert.equal(handle({ type: "keyDown", key: "PageDown" }), false);
  assert.equal(handle({ type: "keyDown", key: "PageDown", shift: true }), false);
});

test("hard reload shortcuts bypass the cache and plain reload stays normal", () => {
  const { calls, handle } = setupExtra();
  for (const input of [{ key: "R", control: true, shift: true }, { key: "F5", shift: true }, { key: "F5", control: true }, { key: "F5" }, { key: "r", control: true }]) {
    assert.equal(handle({ type: "keyDown", ...input }), true);
  }
  assert.deepEqual(calls, ["hard:b", "hard:b", "hard:b", "reload:b", "reload:b"]);
});

test("Escape stops loading only for a loading page, never otherwise", () => {
  const loading = setupExtra({ loading: true });
  assert.equal(loading.handle({ type: "keyDown", key: "Escape" }), false);
  assert.equal(loading.handle({ type: "keyDown", key: "Escape", shift: true }, { fromPage: true }), false);
  assert.equal(loading.handle({ type: "keyDown", key: "Escape" }, { fromPage: true }), true);
  assert.deepEqual(loading.calls, ["stop:b"]);

  const idle = setupExtra();
  assert.equal(idle.handle({ type: "keyDown", key: "Escape" }, { fromPage: true }), false);
  assert.deepEqual(idle.calls, []);
});

test("find-next and find-previous shortcuts", () => {
  const { calls, handle } = setupExtra();
  for (const input of [
    { key: "g", control: true }, { key: "F3" }, { key: "G", control: true, shift: true }, { key: "F3", shift: true }
  ]) {
    assert.equal(handle({ type: "keyDown", ...input }), true);
  }
  assert.deepEqual(calls, ["command:find-next", "command:find-next", "command:find-previous", "command:find-previous"]);
  assert.equal(handle({ type: "keyDown", key: "g" }), false);
  assert.equal(handle({ type: "keyDown", key: "G", shift: true }), false);
});

test("shortcuts a site may use itself reach the page first", async () => {
  const { pageFirstCommand, PAGE_FIRST_COMMANDS } = await import("../keyboard-shortcuts.mjs");
  const { calls, handle } = setupExtra();
  const pageKeys = [
    [{ key: "k", control: true }, "command-bar"], [{ key: "f", control: true }, "find"], [{ key: "d", control: true }, "bookmark"],
    [{ key: "h", control: true }, "history"], [{ key: "j", control: true }, "downloads"], [{ key: "u", control: true }, "view-source"],
    [{ key: "s", control: true }, "save-page"], [{ key: "p", control: true }, "print"], [{ key: "g", control: true }, "find-next"],
    [{ key: "G", control: true, shift: true }, "find-previous"], [{ key: "F3" }, "find-next"], [{ key: "F3", shift: true }, "find-previous"]
  ];
  for (const [input, name] of pageKeys) {
    assert.equal(pageFirstCommand(input), name);
    assert.ok(PAGE_FIRST_COMMANDS.includes(name));
    assert.equal(handle({ type: "keyDown", ...input }, { fromPage: true }), false, `${input.key} should go to the page`);
  }
  assert.deepEqual(calls, []);
  // Reserved shortcuts stay with the browser, as in Chrome.
  for (const input of [{ key: "t", control: true }, { key: "w", control: true }, { key: "l", control: true }, { key: "Tab", control: true }]) {
    assert.equal(pageFirstCommand(input), null);
    assert.equal(handle({ type: "keyDown", ...input }, { fromPage: true }), true);
  }
  // From the browser's own UI they still act at once.
  assert.equal(handle({ type: "keyDown", key: "k", control: true }), true);
  assert.equal(pageFirstCommand({ key: "k", control: true, alt: true }), null);
});
