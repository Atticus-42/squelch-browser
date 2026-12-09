import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { buildContextMenuTemplate } from "../context-menu.mjs";
import { foldScript, SETTLE_FOLD_SCRIPT } from "../boosts-picker.mjs";
import { validZap } from "../boosts.mjs";

const plain = label => label.replace(/&(&?)/gu, "$1");
const labels = template => template.map(item => item.type === "separator" ? "---" : plain(item.label));

test("the page menu offers Squelch this only when the page allows it, and passes the click position", () => {
  const calls = [];
  const actions = { squelchThis: (x, y) => calls.push([x, y]), back() {}, forward() {}, reload() {}, edit() {}, find() {}, reader() {}, downloadAllLinks() {} };
  const params = { x: 120, y: 48 };
  assert.ok(!labels(buildContextMenuTemplate(params, { squelch: false }, actions)).includes("Squelch this"));
  const menu = buildContextMenuTemplate(params, { squelch: true }, actions);
  assert.equal(labels(menu).at(-1), "Squelch this");
  menu.at(-1).click();
  assert.deepEqual(calls, [[120, 48]]);
});

test("Squelch this also shows on links and images, but not in text fields or on chrome menus", () => {
  const actions = { squelchThis() {}, openTab() {}, copyText() {}, downloadLink() {}, copyImageAt() {} };
  assert.equal(labels(buildContextMenuTemplate({ linkURL: "https://a.test/x" }, { squelch: true }, actions)).at(-1), "Squelch this");
  assert.equal(labels(buildContextMenuTemplate({ mediaType: "image", srcURL: "https://a.test/i.png" }, { squelch: true }, actions)).at(-1), "Squelch this");
  const field = buildContextMenuTemplate({ isEditable: true }, { squelch: true }, { ...actions, edit() {} });
  assert.ok(!labels(field).includes("Squelch this"));
  assert.ok(!labels(buildContextMenuTemplate({ linkURL: "https://a.test/x" }, { squelch: true, page: false }, actions)).includes("Squelch this"));
});

function pageWith({ reduced = false, animate = true } = {}) {
  const dom = new JSDOM('<div id="ad" class="promo">Offer</div><p id="copy">Text</p>', { runScripts: "outside-only" });
  const { window } = dom;
  const log = { animations: [], cancelled: 0 };
  window.matchMedia = query => ({ matches: reduced && /reduced-motion/u.test(query) });
  window.document.elementFromPoint = () => window.document.querySelector("#ad");
  if (animate) {
    window.Element.prototype.animate = function animate(frames, options) {
      const animation = { frames, options, finished: Promise.resolve(), cancel() { log.cancelled++; }, effect: { target: this } };
      log.animations.push(animation);
      return animation;
    };
  }
  return { dom, window, log };
}

test("squelching folds the element to a hairline in 120 ms and returns a selector that Zap storage accepts", async () => {
  const { dom, window, log } = pageWith();
  const selector = await window.eval(foldScript(10, 12));
  assert.equal(selector, "#ad");
  assert.ok(validZap(selector));
  assert.equal(log.animations.length, 1);
  assert.equal(log.animations[0].options.duration, 120);
  assert.equal(log.animations[0].options.fill, "forwards", "stays folded until the saved rule hides it");
  assert.match(log.animations[0].frames.at(-1).transform, /scaleY\(0\.0?2\)/u);
  dom.window.close();
});

test("reduced motion hides at once, with no animation", async () => {
  const { dom, window, log } = pageWith({ reduced: true });
  assert.equal(await window.eval(foldScript(10, 12)), "#ad");
  assert.equal(log.animations.length, 0);
  dom.window.close();
});

test("a page without Web Animations still works, and the page body is never squelched", async () => {
  const { dom, window } = pageWith({ animate: false });
  assert.equal(await window.eval(foldScript(1, 1)), "#ad");
  window.document.elementFromPoint = () => window.document.body;
  assert.equal(await window.eval(foldScript(1, 1)), "");
  window.document.elementFromPoint = () => null;
  assert.equal(await window.eval(foldScript(1, 1)), "");
  dom.window.close();
});

test("the fold is released once the saved rule hides the element, so Undo restores it at full size", async () => {
  const { dom, window, log } = pageWith();
  await window.eval(foldScript(10, 12));
  window.document.head.insertAdjacentHTML("beforeend", "<style>#ad { display: none !important; }</style>");
  await window.eval(SETTLE_FOLD_SCRIPT);
  assert.equal(log.cancelled, 1);
  // Nothing left to release a second time.
  await window.eval(SETTLE_FOLD_SCRIPT);
  assert.equal(log.cancelled, 1);
  dom.window.close();
});
