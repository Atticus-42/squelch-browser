import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { boostSite, buildBoostCss, buildZapCss, cleanBoost, cleanBoosts, MAX_BOOST_CSS, selectorFor, validZap } from "../boosts.mjs";
import { ZAP_SCRIPT, STOP_ZAP_SCRIPT } from "../boosts-picker.mjs";
import { pickSettings } from "../backup.mjs";
import { acceptSetting, localItems } from "../sync.mjs";

test("customizations share the existing site scope and exclude internal pages", () => {
  assert.equal(boostSite("https://news.example.co.uk/a"), "example.co.uk");
  assert.equal(boostSite("http://www.example.com:8080/"), "example.com");
  assert.equal(boostSite("http://127.0.0.1:8080/"), "127.0.0.1");
  for (const url of ["file:///fox/ui/index.html", "about:blank", "data:text/html,x", "broken"]) assert.equal(boostSite(url), "");
});

test("selector prefers a unique stable id, including escaped punctuation and leading digits", () => {
  const dom = new JSDOM('<div id="-1:advert"></div><div id="12 banner"></div><div id="☀"></div>');
  for (const element of dom.window.document.querySelectorAll("div")) {
    const selector = selectorFor(element);
    assert.ok(selector.startsWith("#"), selector);
    assert.ok(validZap(selector), selector);
    assert.deepEqual([...dom.window.document.querySelectorAll(selector)], [element]);
  }
  dom.window.close();
});

test("selector uses stable classes, avoids changing hashes, and anchors repeated elements", () => {
  const dom = new JSDOM('<main id="feed"><aside class="css-4fa4bf98 promo"></aside><article><p class="item">one</p><p class="item">two</p></article></main>');
  const doc = dom.window.document;
  assert.equal(selectorFor(doc.querySelector("aside")), "aside.promo");
  const second = doc.querySelectorAll("p")[1];
  const selector = selectorFor(second);
  assert.match(selector, /:nth-of-type\(2\)/u);
  assert.ok(validZap(selector));
  assert.deepEqual([...doc.querySelectorAll(selector)], [second]);
  doc.querySelector("aside").className = "css-87fc943a promo";
  assert.equal(doc.querySelector("aside.promo"), doc.querySelector("aside"));
  dom.window.close();
});

test("duplicate ids fall back to a unique path and document roots cannot be picked", () => {
  const dom = new JSDOM('<div id="same"></div><div id="same"></div>');
  const doc = dom.window.document;
  const second = doc.querySelectorAll("div")[1];
  const selector = selectorFor(second);
  assert.ok(validZap(selector));
  assert.deepEqual([...doc.querySelectorAll(selector)], [second]);
  assert.equal(selectorFor(doc.body), "");
  assert.equal(selectorFor(doc.documentElement), "");
  assert.equal(selectorFor(null), "");
  dom.window.close();
});

test("imported zaps cannot inject rules and all data is bounded", () => {
  for (const selector of ["#x} body {color:red}", "@import 'x'", "body", "html", "*", "a, body", "#x\n{", "x".repeat(2049)]) assert.equal(validZap(selector), false, selector);
  const value = cleanBoost({ font: "bad", colors: "bad", size: 900, css: "x".repeat(MAX_BOOST_CSS + 2), zaps: ["#x", "#x", "#x}body{}"] });
  assert.equal(value.font, "default"); assert.equal(value.colors, "default"); assert.equal(value.size, 130);
  assert.equal(value.css.length, MAX_BOOST_CSS); assert.deepEqual(value.zaps, ["#x"]);
  assert.equal(cleanBoost({ size: -1 }).size, 90);
  assert.equal(cleanBoost({ size: NaN }).size, 100);
  assert.deepEqual(Object.keys(cleanBoosts({ "example.com": value, "https://example.com": {}, "x.example.com": {}, "example.com/path": {} })), ["example.com"]);
});

test("CSS builds every look preset and master off removes all changes", () => {
  assert.equal(buildBoostCss({}), "");
  assert.equal(buildZapCss({}), "");
  for (const font of ["sans", "serif", "mono", "readable"]) assert.match(buildBoostCss({ font }), /font-family:.*!important/u);
  for (const colors of ["dark", "sepia", "contrast"]) assert.match(buildBoostCss({ colors }), /background-color: #[0-9a-f]{6} !important/u);
  assert.match(buildBoostCss({ size: 130 }), /font-size: 130%/u);
  assert.match(buildBoostCss({ font: "readable" }), /line-height: 1.7/u);
  assert.equal(buildZapCss({ zaps: ["#ad", "div.promo"] }), "#ad { display: none !important; }\ndiv.promo { display: none !important; }");
  const off = { enabled: false, font: "serif", colors: "dark", size: 120, css: "p{color:red}", zaps: ["#ad"] };
  assert.equal(buildBoostCss(off), ""); assert.equal(buildZapCss(off), "");
});

test("custom CSS stays text and cannot load external resources, including escaped functions", () => {
  const css = 'p { color: tomato; } </style><script>window.breakout = true</script>';
  assert.equal(buildBoostCss({ css }), css);
  for (const css of ['@import "https://example.com/x.css";', 'p{background:url(https://example.com/x)}', 'p{background:u/**/rl(x)}', String.raw`p{background:\75 rl(x)}`, 'p{background:image-set("https://example.com/x" 1x)}']) {
    assert.equal(buildBoostCss({ css }), "", css);
    assert.ok(buildZapCss({ css, zaps: ["#ad"] }).includes("display: none"));
  }
});

test("settings backup and sync carry bounded site customizations", () => {
  const boosts = { "example.com": cleanBoost({ css: "p{color:red}", zaps: ["#ad"], enabled: false }) };
  assert.deepEqual(pickSettings({ boosts }).boosts, boosts);
  assert.equal(acceptSetting("boosts", boosts), true);
  assert.equal(acceptSetting("boosts", []), false);
  const items = localItems("settings", { boosts });
  assert.deepEqual(items.get("boosts"), boosts);
});

test("preload inserts sheets before page scripts, replaces them live, and skips internal pages", async () => {
  const source = readFileSync(new URL("../preload-boosts.cjs", import.meta.url), "utf8");
  const inserted = []; const removed = []; const listeners = {};
  const window = {}; window.top = window;
  const electron = {
    ipcRenderer: { sendSync: () => ({ look: "p{color:red}", zaps: "#ad{display:none}" }), on: (channel, fn) => { listeners[channel] = fn; } },
    webFrame: { insertCSS: async css => { inserted.push(css); return inserted.length; }, removeInsertedCSS: async key => { removed.push(key); } }
  };
  vm.runInNewContext(source, { require: () => electron, location: { protocol: "https:" }, window });
  assert.equal(inserted.length, 2);
  await new Promise(resolve => setImmediate(resolve));
  listeners["fox:boosts:apply"]({}, { look: "p{color:blue}", zaps: "" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(removed, [1, 2]);
  listeners["fox:boosts:apply"]({}, {});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(removed, [1, 2, 3]);
  vm.runInNewContext(source, { require: () => electron, location: { protocol: "file:" }, window });
  assert.equal(inserted.length, 3);
});

test("picker consumes a page click and cleans up on selection and Escape", async () => {
  const dom = new JSDOM('<button id="advert">Offer</button>', { runScripts: "outside-only" });
  const { window } = dom;
  let clicked = false;
  const button = window.document.querySelector("button");
  button.addEventListener("click", () => { clicked = true; });
  const result = window.eval(ZAP_SCRIPT);
  button.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true }));
  button.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
  assert.equal(await result, "#advert"); assert.equal(clicked, false);
  assert.equal(window.document.querySelector("fox-zap-picker"), null);
  const cancel = window.eval(ZAP_SCRIPT);
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(await cancel, "");
  assert.equal(window.document.querySelector("fox-zap-picker"), null);
  const stop = window.eval(ZAP_SCRIPT); window.eval(STOP_ZAP_SCRIPT);
  assert.equal(await stop, "");
  dom.window.close();
});
