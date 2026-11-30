import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM, VirtualConsole } from "jsdom";
import { appSource } from "./load-app.mjs";

const here = new URL("../ui/", import.meta.url);

async function mountApp(initialState = {}) {
  const html = await readFile(new URL("index.html", here), "utf8");
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", error => errors.push(error));
  const dom = new JSDOM(html, { runScripts: "dangerously", virtualConsole });
  const { window } = dom;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.requestAnimationFrame = cb => { cb(); return 1; };

  let pushState = null;
  let pushPermissions = null;
  let chromeCalls = 0;
  window.foxBrowser = {
    getState: async () => initialState,
    onState(fn) { pushState = fn; },
    onPermissions(fn) { pushPermissions = fn; },
    onFocusAddress() {},
    setChrome() { chromeCalls += 1; },
    activateTab() {},
    closeTab() {}
  };

  const intervals = new Map();
  let nextIntervalId = 1;
  window.setInterval = (fn, ms) => {
    const id = nextIntervalId++;
    intervals.set(id, { fn, ms });
    return id;
  };
  window.clearInterval = id => {
    intervals.delete(id);
  };

  const app = await appSource(window);
  await window.eval(`(async () => { ${app} })()`);
  await new Promise(resolve => setTimeout(resolve, 0));

  return {
    dom,
    window,
    errors,
    intervals,
    push: next => pushState(next),
    permissions: list => pushPermissions(list),
    chromeCalls: () => chromeCalls
  };
}

test("permission checkbox defaults to this visit for sensitive requests and Always for notifications", async t => {
  const ctx = await mountApp({ tabs: [], bookmarks: [], ui: {} });
  t.after(() => ctx.dom.window.close());
  const checkbox = ctx.window.document.querySelector("#permission-remember");
  for (const keys of [["camera"], ["microphone"], ["location"], ["screen"], ["midi"], ["clipboard-read"], ["idle-detection"], ["window-management"], ["storage-access"], ["keyboard-lock"], ["notifications", "camera"]]) {
    ctx.permissions([{ id: keys.join(","), origin: "https://example.com", keys, labels: ["use a device"] }]);
    assert.equal(checkbox.checked, false, `${keys} should default to this visit`);
  }
  ctx.permissions([{ id: "notifications", origin: "https://example.com", keys: ["notifications"], labels: ["show notifications"] }]);
  assert.equal(checkbox.checked, true);
  assert.equal(checkbox.closest("label").textContent.trim(), "Always for this site");
  assert.deepEqual(ctx.errors, []);
});

test("renderTabs skips DOM rebuild on unrelated state pushes and rebuilds on real tab changes", async t => {
  const baseTab = { id: "t1", title: "Example", url: "https://example.com", favicon: "", loading: false, pinned: false, sleeping: false, audible: false, muted: false, groupId: null, autoRefresh: 0, shield: { blocked: 1 } };
  const tab2 = { id: "t2", title: "Other", url: "https://other.test", favicon: "", loading: false, pinned: false, sleeping: false, audible: false, muted: false, groupId: null, autoRefresh: 0 };
  const initial = { tabs: [baseTab, tab2], activeTabId: "t1", bookmarks: [], groups: [], ui: { verticalTabs: false, tabPreviews: false }, shortcuts: { "close-tab": "Ctrl+W" } };
  const ctx = await mountApp(initial);
  t.after(() => ctx.dom.window.close());

  const tabsEl = ctx.window.document.querySelector("#tabs");
  const firstNode = tabsEl.querySelector('.tab[data-tab-id="t1"]');
  assert.ok(firstNode);

  // Unrelated state push (e.g. ad blocker count changed): same DOM node must be reused.
  ctx.push({ ...initial, tabs: [{ ...baseTab, shield: { blocked: 42 } }, tab2] });
  assert.strictEqual(tabsEl.querySelector('.tab[data-tab-id="t1"]'), firstNode);

  // Focus on close button survives both a skipped render and a real redraw.
  const closeBtn = firstNode.querySelector(".close");
  closeBtn.focus();
  assert.strictEqual(ctx.window.document.activeElement, closeBtn);
  ctx.push({ ...initial, tabs: [{ ...baseTab, shield: { blocked: 99 } }, tab2] });
  assert.strictEqual(ctx.window.document.activeElement, closeBtn);

  // Real change (title updated): rebuilds and restores focus to the new close button.
  ctx.push({ ...initial, tabs: [{ ...baseTab, title: "Updated" }, tab2] });
  const rebuiltNode = tabsEl.querySelector('.tab[data-tab-id="t1"]');
  assert.notStrictEqual(rebuiltNode, firstNode);
  assert.equal(rebuiltNode.querySelector(".title").textContent, "Updated");
  assert.strictEqual(ctx.window.document.activeElement, rebuiltNode.querySelector(".close"));

  // Shortcut change triggers rebuild so tooltips update.
  ctx.push({ ...initial, tabs: [{ ...baseTab, title: "Updated" }, tab2], shortcuts: { "close-tab": "Alt+W" } });
  const shortcutNode = tabsEl.querySelector('.tab[data-tab-id="t1"]');
  assert.notStrictEqual(shortcutNode, rebuiltNode);
  assert.match(shortcutNode.querySelector(".close").title, /Alt\+W/);

  assert.deepEqual(ctx.errors, []);
});

test("renderTabs stale catch-up redraws after drag ends even if signature matches", async t => {
  const initial = {
    tabs: [{ id: "t1", title: "One", url: "https://one.test" }, { id: "t2", title: "Two", url: "https://two.test" }],
    activeTabId: "t1",
    bookmarks: [],
    groups: [],
    ui: {}
  };
  const ctx = await mountApp(initial);
  t.after(() => ctx.dom.window.close());

  const tabsEl = ctx.window.document.querySelector("#tabs");
  const nodeBefore = tabsEl.querySelector('.tab[data-tab-id="t1"]');

  const dragStart = new ctx.window.Event("dragstart", { bubbles: true });
  dragStart.dataTransfer = { effectAllowed: "", setData() {} };
  nodeBefore.dispatchEvent(dragStart);

  // Push while dragging marks tabsStale without rebuilding.
  ctx.push({ ...initial });
  assert.strictEqual(tabsEl.querySelector('.tab[data-tab-id="t1"]'), nodeBefore);

  const dragEnd = new ctx.window.Event("dragend", { bubbles: true });
  dragEnd.dataTransfer = { dropEffect: "move" };
  nodeBefore.dispatchEvent(dragEnd);

  // Stale catch-up must have rebuilt the tab strip.
  assert.notStrictEqual(tabsEl.querySelector('.tab[data-tab-id="t1"]'), nodeBefore);
  assert.deepEqual(ctx.errors, []);
});

test("renderBookmarks toggles visibility without rebuilding children, and rebuilds on bookmark changes", async t => {
  const bookmarks = [{ title: "Docs", url: "https://docs.test" }];
  const initial = {
    tabs: [{ id: "t1", url: "" }, { id: "t2", url: "https://site.test" }],
    activeTabId: "t1",
    bookmarks,
    savedGroups: [],
    ui: { bookmarksBar: "newtab" }
  };
  const ctx = await mountApp(initial);
  t.after(() => ctx.dom.window.close());

  const bar = ctx.window.document.querySelector("#bookmark-bar");
  assert.equal(bar.hidden, false);
  const firstButton = bar.querySelector("button");
  assert.equal(firstButton.textContent, "Docs");

  // Switch to a tab with a URL: bar hides, but children are not rebuilt.
  ctx.push({ ...initial, activeTabId: "t2" });
  assert.equal(bar.hidden, true);
  assert.strictEqual(bar.querySelector("button"), firstButton);

  // Switch back to new tab: bar shows again, same child DOM node.
  ctx.push({ ...initial, activeTabId: "t1" });
  assert.equal(bar.hidden, false);
  assert.strictEqual(bar.querySelector("button"), firstButton);

  // Actual bookmark change rebuilds children.
  ctx.push({ ...initial, bookmarks: [{ title: "New Docs", url: "https://docs.test" }] });
  assert.notStrictEqual(bar.querySelector("button"), firstButton);
  assert.equal(bar.querySelector("button").textContent, "New Docs");

  assert.deepEqual(ctx.errors, []);
});

test("renderFocus runs no interval while idle and manages the countdown timer when active", async t => {
  const initial = { tabs: [], activeTabId: null, bookmarks: [], ui: {}, focus: { running: false } };
  const ctx = await mountApp(initial);
  t.after(() => ctx.dom.window.close());

  // Idle: no 1-second interval scheduled.
  assert.equal(ctx.intervals.size, 0);
  const button = ctx.window.document.querySelector("#focus-button");
  assert.equal(button.classList.contains("running"), false);

  // Start a Focus session: interval starts and countdown renders.
  const endAt = Date.now() + 25 * 60000;
  ctx.push({ ...initial, focus: { running: true, kind: "focus", minutes: 25, endAt } });
  assert.equal(ctx.intervals.size, 1);
  assert.equal(button.classList.contains("running"), true);
  assert.equal(ctx.window.document.querySelector("#focus-minutes").hidden, false);

  // End the session: interval is cleared and UI returns to idle.
  ctx.push({ ...initial, focus: { running: false } });
  assert.equal(ctx.intervals.size, 0);
  assert.equal(button.classList.contains("running"), false);
  assert.equal(ctx.window.document.querySelector("#focus-minutes").hidden, true);

  assert.deepEqual(ctx.errors, []);
});
