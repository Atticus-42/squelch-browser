import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";

import { appSource } from "./load-app.mjs";

async function mount(extra = {}) {
  const dom = new JSDOM(await readFile(new URL("../ui/index.html", import.meta.url), "utf8"), { runScripts: "dangerously" });
  const { window } = dom;
  const calls = [];
  let push, command;
  const base = { tabs: [{ id: "a", title: "Story", url: "https://news.example/story", readable: true }], activeTabId: "a", bookmarks: [], ui: {}, shortcuts: {}, extensions: [] };
  window.foxBrowser = {
    getState: async () => ({ ...base, ...extra }), onState: callback => { push = callback; }, onFocusAddress() {}, onCommand: callback => { command = callback; },
    setOverlay() {}, setChrome() {}, focusCommand() {}, extensionsMenu: position => calls.push(position)
  };
  await window.eval(`(async () => { ${await appSource(window)} })()`);
  await new Promise(resolve => setTimeout(resolve, 0));
  const $ = selector => window.document.querySelector(selector);
  return { window, $, calls, push: state => push(state), command: name => command(name), shown: () => ["focus", "extensions", "factcheck"].filter(name => !$(`#${name}-button`).hidden) };
}
const session = { running: true, endAt: Date.now() + 25 * 60000, minutes: 25, kind: "focus" };

test("focus, extensions and fact-check buttons show only while they are in use", async t => {
  const ui = await mount();
  t.after(() => ui.window.close());
  assert.deepEqual(ui.shown(), []);
  ui.push({ focus: session });
  assert.deepEqual(ui.shown(), ["focus"]);
  ui.push({ extensionsInstalled: true });
  assert.deepEqual(ui.shown(), ["focus", "extensions"]);
  ui.push({ factCheckReady: true });
  assert.deepEqual(ui.shown(), ["focus", "extensions", "factcheck"]);
  ui.push({ focus: { running: false }, extensionsInstalled: false, factCheckReady: false });
  assert.deepEqual(ui.shown(), []);
});

test("someone who already uses them sees them from the start", async t => {
  const ui = await mount({ focus: session, extensionsInstalled: true, factCheckReady: true });
  t.after(() => ui.window.close());
  assert.deepEqual(ui.shown(), ["focus", "extensions", "factcheck"]);
});

test("a button that hides hands the keyboard to a button beside it", async t => {
  const ui = await mount({ focus: session, extensionsInstalled: true });
  t.after(() => ui.window.close());
  const { document } = ui.window;
  ui.$("#focus-button").focus();
  ui.push({ focus: { running: false } });
  assert.equal(document.activeElement, ui.$("#extensions-button"));
  ui.push({ extensionsInstalled: false });
  assert.ok(document.activeElement.closest(".toolbar") && !document.activeElement.closest("[hidden]"), document.activeElement.id);
  // Only the button that hid gives the keyboard away.
  ui.push({ focus: session });
  ui.$("#address").focus();
  ui.push({ focus: { running: false } });
  assert.equal(document.activeElement, ui.$("#address"));
});

test("the extensions menu still opens while its button is hidden", async t => {
  const ui = await mount();
  t.after(() => ui.window.close());
  ui.command("extensions");
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.calls[0].anchor.width, 240);
});
