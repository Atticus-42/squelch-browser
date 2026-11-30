import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { appSource } from "./load-app.mjs";

const here = new URL("../ui/", import.meta.url);
async function setup(verticalTabs = false) {
  const dom = new JSDOM(await readFile(new URL("index.html", here), "utf8"), { runScripts: "dangerously" });
  const calls = [];
  let update;
  let command;
  let current = { tabs: ["a", "b", "c"].map(id => ({ id, title: id, url: "https://example.com" })), activeTabId: "a", ui: { verticalTabs } };
  dom.window.foxBrowser = {
    getState: async () => current,
    onState: callback => { update = callback; },
    onFocusAddress() {},
    onCommand: callback => { command = callback; },
    activateTab: id => calls.push(["activate", id]),
    closeTab: id => calls.push(["close", id]),
    tabMenu: id => calls.push(["menu", id]),
    setOverlay: (...args) => calls.push(["overlay", ...args])
  };
  await dom.window.eval(`(async () => { ${await appSource(dom.window)} })()`);
  const document = dom.window.document;
  return { dom, document, calls, command: name => command(name), update: next => { current = { ...current, ...next }; update(current); },
    key: (element, key, options = {}) => element.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options })) };
}

for (const vertical of [false, true]) test(`tabs support ${vertical ? "vertical" : "horizontal"} keyboard navigation and keep focus through updates`, async t => {
  const ui = await setup(vertical);
  t.after(() => ui.dom.window.close());
  const strip = ui.document.querySelector("#tabs");
  assert.equal(strip.getAttribute("role"), "tablist");
  assert.equal(strip.getAttribute("aria-orientation"), vertical ? "vertical" : "horizontal");
  let items = [...strip.querySelectorAll('[role="tab"]')];
  assert.deepEqual(items.map(item => item.tabIndex), [0, -1, -1]);
  items[0].focus();
  ui.key(items[0], vertical ? "ArrowDown" : "ArrowRight");
  assert.equal(ui.document.activeElement.dataset.tabId, "b");
  assert.deepEqual(ui.calls.at(-1), ["activate", "b"]);
  ui.update({});
  assert.equal(ui.document.activeElement.dataset.tabId, "b");
  assert.equal(ui.document.activeElement.tabIndex, 0);
  assert.equal(strip.querySelectorAll('.tab[tabindex="0"]').length, 1);
  ui.update({ activeTabId: "b" });
  assert.equal(ui.document.activeElement.dataset.tabId, "b");
  ui.key(ui.document.activeElement, "End");
  assert.equal(ui.document.activeElement.dataset.tabId, "c");
  ui.key(ui.document.activeElement, "Home");
  assert.equal(ui.document.activeElement.dataset.tabId, "a");
  ui.key(ui.document.activeElement, vertical ? "ArrowUp" : "ArrowLeft");
  assert.equal(ui.document.activeElement.dataset.tabId, "c");
  ui.key(ui.document.activeElement, "Home");
  ui.key(ui.document.activeElement, "ContextMenu");
  assert.deepEqual(ui.calls.at(-1), ["menu", "a"]);
  ui.key(ui.document.activeElement, "F10", { shiftKey: true });
  assert.deepEqual(ui.calls.at(-1), ["menu", "a"]);
  ui.key(ui.document.activeElement, "Delete");
  assert.deepEqual(ui.calls.at(-1), ["close", "a"]);
  ui.update({ tabs: [{ id: "b", title: "b" }, { id: "c", title: "c" }], activeTabId: "b" });
  assert.equal(ui.document.activeElement.dataset.tabId, "b");
});

test("palette exposes its active result and restores focus on Escape or Tab", async t => {
  const ui = await setup();
  t.after(() => ui.dom.window.close());
  const trigger = ui.document.querySelector("#workspace-button");
  const input = ui.document.querySelector("#palette-input");
  trigger.focus();
  ui.command("command-bar");
  await Promise.resolve();
  assert.equal(ui.document.activeElement, input);
  assert.equal(input.getAttribute("role"), "combobox");
  assert.ok(ui.document.getElementById(input.getAttribute("aria-activedescendant")));
  ui.key(input, "Escape");
  assert.equal(ui.document.querySelector("#palette").hidden, true);
  assert.equal(ui.document.activeElement, trigger);
  ui.command("command-bar");
  await Promise.resolve();
  ui.key(input, "Tab");
  assert.equal(ui.document.querySelector("#palette").hidden, true);
});

test("downloads and panel picker receive focus and dismiss with Escape", async t => {
  const ui = await setup();
  t.after(() => ui.dom.window.close());
  const trigger = ui.document.querySelector("#workspace-button");
  for (const [command, panel, layer] of [["downloads", "#downloads-panel", "#downloads-layer"], ["add-panel", "#panel-picker", "#panel-picker-layer"]]) {
    trigger.focus();
    ui.command(command);
    await Promise.resolve();
    assert.ok(ui.document.querySelector(panel).contains(ui.document.activeElement));
    ui.key(ui.document.activeElement, "Escape");
    assert.equal(ui.document.querySelector(layer).hidden, true);
    assert.equal(ui.document.activeElement, trigger);
  }
});

test("palette restores a tab opener after the strip rerenders", async t => {
  const ui = await setup();
  t.after(() => ui.dom.window.close());
  ui.document.querySelector('.tab[data-tab-id="a"]').focus();
  ui.command("command-bar");
  await Promise.resolve();
  ui.update({});
  assert.equal(ui.document.activeElement.id, "palette-input");
  ui.key(ui.document.activeElement, "Escape");
  assert.equal(ui.document.activeElement.dataset.tabId, "a");
});
