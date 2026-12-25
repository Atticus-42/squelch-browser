import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { appSource } from "./load-app.mjs";

async function setup(t) {
  const dom = new JSDOM(await readFile(new URL("../ui/index.html", import.meta.url), "utf8"), { runScripts: "dangerously" });
  t.after(() => dom.window.close());
  const calls = [];
  const frames = new Map();
  let serial = 0;
  let boundsListener;
  let command;
  const bounds = { area: { x: 100, y: 80, width: 1006, height: 600 }, divider: { x: 600, y: 80, width: 6, height: 600 }, ratio: 0.5 };
  dom.window.requestAnimationFrame = callback => { frames.set(++serial, callback); return serial; };
  dom.window.cancelAnimationFrame = id => frames.delete(id);
  dom.window.foxBrowser = {
    getState: async () => ({ tabs: [], activeTabId: null }), onState() {}, onFocusAddress() {},
    onCommand: callback => { command = callback; },
    getSplitBounds: async () => bounds,
    onSplitBounds: callback => { boundsListener = callback; },
    setSplitRatio: ratio => calls.push(["ratio", ratio]),
    setOverlay: open => calls.push(["overlay", open])
  };
  await dom.window.eval(`(async () => { ${await appSource(dom.window)} })()`);
  await Promise.resolve();
  const divider = dom.window.document.querySelector("#split-divider");
  const pointer = (target, type, x, id = 1) => {
    const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0 });
    Object.defineProperty(event, "pointerId", { value: id });
    target.dispatchEvent(event);
  };
  const frame = () => { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback()); };
  return { dom, divider, calls, pointer, frame, command: name => command(name), bounds: value => boundsListener(value) };
}

test("divider follows native bounds, throttles dragging, flushes release, and resets on double click", async t => {
  const ui = await setup(t);
  assert.ok(ui.divider, "divider exists");
  assert.equal(ui.divider.hidden, false);
  assert.equal(ui.divider.style.left, "600px");
  assert.equal(ui.divider.style.top, "80px");
  ui.pointer(ui.divider, "pointerdown", 603);
  ui.pointer(ui.dom.window, "pointermove", 703);
  ui.pointer(ui.dom.window, "pointermove", 753);
  assert.deepEqual(ui.calls, [["overlay", true]]);
  ui.frame();
  assert.deepEqual(ui.calls.at(-1), ["ratio", 0.65]);
  ui.pointer(ui.dom.window, "pointermove", 803);
  ui.pointer(ui.dom.window, "pointerup", 853);
  assert.deepEqual(ui.calls.slice(-2), [["ratio", 0.75], ["overlay", false]]);
  ui.frame();
  assert.equal(ui.calls.filter(call => call[0] === "ratio").length, 2);
  ui.divider.dispatchEvent(new ui.dom.window.MouseEvent("dblclick", { bubbles: true }));
  assert.deepEqual(ui.calls.at(-1), ["ratio", 0.5]);
});

test("ending a divider drag preserves another open overlay and cancellation drops queued ratios", async t => {
  const ui = await setup(t);
  ui.command("command-bar");
  assert.deepEqual(ui.calls, [["overlay", true]]);
  ui.pointer(ui.divider, "pointerdown", 603);
  ui.pointer(ui.dom.window, "pointermove", 903);
  ui.pointer(ui.dom.window, "pointercancel", 903);
  ui.frame();
  assert.deepEqual(ui.calls, [["overlay", true]]);
  ui.dom.window.document.querySelector("#palette-input").dispatchEvent(new ui.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.deepEqual(ui.calls, [["overlay", true], ["overlay", false]]);
});

test("divider cancels on blur or split exit and ignores unrelated pointers", async t => {
  const ui = await setup(t);
  assert.ok(ui.divider, "divider exists");
  ui.pointer(ui.divider, "pointerdown", 603);
  ui.pointer(ui.dom.window, "pointermove", 903, 2);
  ui.frame();
  assert.equal(ui.calls.length, 1);
  ui.dom.window.dispatchEvent(new ui.dom.window.Event("blur"));
  assert.deepEqual(ui.calls.at(-1), ["overlay", false]);
  ui.pointer(ui.divider, "pointerdown", 603);
  ui.pointer(ui.dom.window, "pointermove", 903);
  ui.bounds(null);
  ui.frame();
  assert.equal(ui.divider.hidden, true);
  assert.deepEqual(ui.calls.at(-1), ["overlay", false]);
  assert.equal(ui.calls.some(call => call[0] === "ratio"), false);
});

test("tab names tell screen readers about pinned, sleeping, muted and playing tabs", async t => {
  const dom = new JSDOM(await readFile(new URL("../ui/index.html", import.meta.url), "utf8"), { runScripts: "dangerously" });
  t.after(() => dom.window.close());
  const tab = (id, extra) => ({ id, title: id, url: `https://${id}.example/`, ...extra });
  dom.window.foxBrowser = {
    getState: async () => ({ activeTabId: "Plain", tabs: [
      tab("Plain"), tab("Mail", { pinned: true, muted: true, audible: true }), tab("Film", { audible: true }),
      tab("Docs", { sleeping: true }), tab("Stuck", { unresponsive: true })
    ] }),
    onState() {}, onFocusAddress() {}
  };
  await dom.window.eval(`(async () => { ${await appSource(dom.window)} })()`);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual([...dom.window.document.querySelectorAll(".tab")].map(item => item.getAttribute("aria-label")),
    ["Plain", "Mail (pinned, muted)", "Film (playing sound)", "Docs (sleeping)", "Stuck (not responding)"]);
});

test("the divider is a keyboard separator that announces where it is", async t => {
  const ui = await setup(t);
  const { divider } = ui;
  const press = key => {
    const event = new ui.dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    divider.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(divider.getAttribute("role"), "separator");
  assert.equal(divider.tabIndex, 0);
  assert.equal(divider.getAttribute("aria-orientation"), "vertical");
  assert.ok(divider.getAttribute("aria-label"));
  assert.deepEqual(["aria-valuemin", "aria-valuemax", "aria-valuenow"].map(name => divider.getAttribute(name)), ["10", "90", "50"]);
  assert.equal(press("ArrowRight"), true);
  press("ArrowRight");
  assert.deepEqual(ui.calls.slice(-2), [["ratio", 0.52], ["ratio", 0.54]], "repeats add up before the new layout arrives");
  assert.equal(divider.getAttribute("aria-valuenow"), "54");
  press("ArrowLeft");
  assert.deepEqual(ui.calls.at(-1), ["ratio", 0.52]);
  press("End");
  press("ArrowRight");
  assert.deepEqual(ui.calls.at(-1), ["ratio", 0.9]);
  press("Home");
  assert.deepEqual(ui.calls.at(-1), ["ratio", 0.1]);
  press("Enter");
  assert.deepEqual(ui.calls.at(-1), ["ratio", 0.5]);
  const sent = ui.calls.length;
  assert.equal(press("a"), false);
  assert.equal(ui.calls.length, sent);
  ui.bounds({ area: { x: 100, y: 80, width: 1006, height: 600 }, divider: { x: 400, y: 80, width: 6, height: 600 }, ratio: 0.3 });
  assert.equal(divider.getAttribute("aria-valuenow"), "30");
});
