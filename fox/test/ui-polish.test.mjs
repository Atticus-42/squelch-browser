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

  let runCommand = null;
  let appMenuCalls = 0;
  const activatedTabs = [];
  window.foxBrowser = {
    getState: async () => initialState,
    onState() {},
    onFocusAddress() {},
    onCommand(fn) { runCommand = fn; },
    setChrome() {},
    setOverlay() {},
    activateTab(id) { activatedTabs.push(id); },
    closeTab() {},
    appMenu() { appMenuCalls += 1; }
  };

  const app = await appSource(window);
  await window.eval(`(async () => { ${app} })()`);
  await new Promise(resolve => setTimeout(resolve, 0));

  return {
    dom,
    window,
    errors,
    triggerCommand: name => runCommand?.(name),
    appMenuCalls: () => appMenuCalls,
    activatedTabs
  };
}

test("#brand is a real button with aria-haspopup=menu and opens the app menu on click", async t => {
  const ctx = await mountApp({ tabs: [], activeTabId: null, bookmarks: [], ui: {} });
  t.after(() => ctx.dom.window.close());

  const brand = ctx.window.document.querySelector("#brand");
  assert.ok(brand);
  assert.equal(brand.tagName, "BUTTON");
  assert.equal(brand.getAttribute("type"), "button");
  assert.equal(brand.getAttribute("aria-haspopup"), "menu");
  // The tooltip helper extends the label with what the menu holds.
  assert.match(brand.getAttribute("aria-label"), /^Squelch menu/u);

  const img = brand.querySelector("img");
  assert.ok(img);
  assert.equal(img.getAttribute("src"), "../assets/squelch-bolt.svg");
  assert.equal(img.getAttribute("alt"), "");

  brand.click();
  assert.equal(ctx.appMenuCalls(), 1);
  assert.deepEqual(ctx.errors, []);
});

test("the bolt marks the current tab, once, and is hidden from screen readers", async t => {
  const tabs = ["one", "two"].map(id => ({ id, title: id, url: `https://${id}.test` }));
  const ctx = await mountApp({ tabs, activeTabId: "two", bookmarks: [], groups: [], ui: {} });
  t.after(() => ctx.dom.window.close());
  const bolts = [...ctx.window.document.querySelectorAll(".tab .now")];
  assert.equal(bolts.length, 1);
  assert.equal(bolts[0].closest(".tab").dataset.tabId, "two");
  assert.equal(bolts[0].getAttribute("aria-hidden"), "true");
  assert.deepEqual(ctx.errors, []);
});

test("hovering command bar rows updates selection in place without rebuilding the list", async t => {
  const initial = {
    tabs: [
      { id: "t1", title: "Active", url: "https://active.test" },
      { id: "t2", title: "Second", url: "https://second.test" },
      { id: "t3", title: "Third", url: "https://third.test" }
    ],
    activeTabId: "t1",
    bookmarks: [],
    groups: [],
    ui: {}
  };
  const ctx = await mountApp(initial);
  t.after(() => ctx.dom.window.close());

  ctx.triggerCommand("command-bar");
  const { document, MouseEvent, KeyboardEvent } = ctx.window;
  const input = document.querySelector("#palette-input");
  const list = document.querySelector("#palette-results");
  const rows = [...list.querySelectorAll('[role="option"]')];
  assert.ok(rows.length >= 3, "Expected at least 3 palette rows");
  assert.equal(rows[0].getAttribute("aria-selected"), "true");
  assert.equal(input.getAttribute("aria-activedescendant"), rows[0].id);

  let scrollCalls = 0;
  for (const row of rows) {
    row.scrollIntoView = () => { scrollCalls += 1; };
  }

  // Hovering another row updates aria-selected and aria-activedescendant in place.
  rows[1].dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  assert.equal(rows[0].isConnected, true);
  assert.equal(rows[1].isConnected, true);
  assert.deepEqual([...list.querySelectorAll('[role="option"]')].slice(0, 2).map((row, index) => row === rows[index]), [true, true]);
  assert.equal(rows[0].getAttribute("aria-selected"), "false");
  assert.equal(rows[1].getAttribute("aria-selected"), "true");
  assert.equal(input.getAttribute("aria-activedescendant"), rows[1].id);
  assert.equal(scrollCalls, 0);

  // Moving again within the same row is a no-op.
  rows[1].dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  assert.equal(rows[1].isConnected, true);
  assert.equal(scrollCalls, 0);

  // Pressing Enter runs the hovered item. The command bar opens on recent commands, so find tab t3 by name.
  const third = rows.find(row => row.textContent.includes("Third"));
  third.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  assert.deepEqual(ctx.activatedTabs, ["t3"]);
  assert.deepEqual(ctx.errors, []);
});
