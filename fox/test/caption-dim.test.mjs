import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";

import { captionColors, dimmedCaptionColors } from "../appearance.mjs";
import { createFoxWindow } from "../window.mjs";
import { appSource } from "./load-app.mjs";

const css = async name => (await readFile(new URL(`../ui/${name}`, import.meta.url), "utf8")).replaceAll("\r\n", "\n");

test("the dimmed buttons use the same scrim as the window around them", async () => {
  const scrims = text => [...text.matchAll(/--fox-scrim: rgba\((\d+), (\d+), (\d+), (\.\d+)\)/gu)].map(match => match.slice(1).map(Number));
  const [dark, light] = scrims(await css("theme.css"));
  const [secret] = scrims(await css("app.css"));
  const mix = (hex, [r, g, b, a]) => `#${[r, g, b].map((channel, at) => Math.round(channel * a + Number.parseInt(hex.slice(1 + at * 2, 3 + at * 2), 16) * (1 - a)).toString(16).padStart(2, "0")).join("")}`;
  for (const [look, scrim] of [[{ dark: true }, dark], [{ dark: false }, light], [{ dark: false, isPrivate: true }, secret]]) {
    const { color, symbolColor } = captionColors(look);
    assert.deepEqual(dimmedCaptionColors(look), { color: mix(color, scrim), symbolColor: mix(symbolColor, scrim) });
  }
});

test("the window dims its buttons, keeps them dimmed through a theme change and restores the new theme", () => {
  const drawn = [];
  const window = { setMenuBarVisibility() {}, contentView: { addChildView() {}, removeChildView() {} }, on() {}, setTitleBarOverlay: value => drawn.push(value.color) };
  class BaseWindow { constructor() { return window; } }
  class WebContentsView { constructor() { this.webContents = { loadFile() {} }; } setBounds() {} }
  const colors = name => ({ color: name, symbolColor: name });
  const win = createFoxWindow({ electron: { BaseWindow, WebContentsView }, uiPath: "u", uiPreloadPath: "p", caption: colors("light"), dimmedCaption: colors("light-dim") });
  win.setCaptionDimmed(true);
  win.setCaptionDimmed(true);
  win.setCaption(colors("dark"), colors("dark-dim"));
  win.setCaptionDimmed(false);
  assert.deepEqual(drawn, ["light-dim", "dark-dim", "dark"]);
});

test("every way the command bar closes restores the buttons", async t => {
  const dom = new JSDOM(await readFile(new URL("../ui/index.html", import.meta.url), "utf8"), { runScripts: "dangerously" });
  const { window } = dom;
  t.after(() => window.close());
  const dims = [];
  let command, focusAddress;
  window.foxBrowser = {
    getState: async () => ({ tabs: [{ id: "a", title: "A", url: "" }], activeTabId: "a", bookmarks: [], ui: {}, shortcuts: {} }),
    onState() {}, onFocusAddress: callback => { focusAddress = callback; }, onCommand: callback => { command = callback; }, setOverlay() {}, setChrome() {},
    dimCaption: value => dims.push(value), createTab() {}
  };
  await window.eval(`(async () => { ${await appSource(window)} })()`);
  await new Promise(resolve => setTimeout(resolve, 0));
  const input = window.document.querySelector("#palette-input");
  const key = name => () => input.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  const ways = {
    escape: key("Escape"), enter: key("Enter"), tab: key("Tab"),
    outside: () => window.document.querySelector("#palette").dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true })),
    "address bar": () => focusAddress({})
  };
  for (const [name, close] of Object.entries(ways)) {
    dims.length = 0;
    command("command-bar");
    assert.deepEqual(dims, [true], name);
    input.focus();
    close();
    assert.equal(window.document.querySelector("#palette").hidden, true, name);
    assert.deepEqual(dims, [true, false], name);
  }
});
