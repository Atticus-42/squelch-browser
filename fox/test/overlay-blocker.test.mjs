import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

import { pageToolsConfig } from "../page-tools.mjs";

// The blocker lives inside the sandboxed preload (it can't import files), between two markers.
const source = readFileSync(new URL("../preload-page-tools.cjs", import.meta.url), "utf8");
const block = source.slice(source.indexOf("/* overlay-blocker:start */"), source.indexOf("/* overlay-blocker:end */"));
assert.ok(block.includes("function createOverlayBlocker"), "the blocker is in the preload");
const createOverlayBlocker = new Function(`${block}; return createOverlayBlocker;`)();

const FULL = "position: fixed; z-index: 99999; left: 0; top: 0; width: 100%; height: 100%;";
const lastTick = () => new Promise(resolve => setImmediate(resolve));

// JSDOM has no layout: an element's size comes from data-w / data-h (default: the whole 1000x800 viewport).
function setup(body, { locked = false } = {}) {
  const dom = new JSDOM(`<!doctype html><html><body style="${locked ? "overflow: hidden;" : ""}">${body}</body></html>`, { pretendToBeVisual: true });
  const { window } = dom;
  let time = 1_000_000;
  const timers = [];
  let clickTrusted = false;
  const blocker = createOverlayBlocker(window, {
    now: () => time,
    trusted: () => clickTrusted,
    viewport: () => ({ width: 1000, height: 800 }),
    measure: element => {
      const width = Number(element.dataset?.w ?? 1000);
      const height = Number(element.dataset?.h ?? 800);
      return { left: 0, top: 0, right: width, bottom: height, width, height };
    },
    schedule: (run, delay) => timers.push({ run, at: time + delay })
  });
  window.scrollTo = () => {};
  return {
    window, document: window.document, blocker,
    advance(ms) { time += ms; },
    // Runs scheduled work that is due, like the page's timers would.
    async flush() {
      await lastTick();
      for (const timer of timers.splice(0).sort((a, b) => a.at - b.at)) if (timer.at <= time) timer.run(); else timers.push(timer);
      await lastTick();
    },
    click(target = window.document.body) { clickTrusted = true; target.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); clickTrusted = false; },
    scroll() { window.dispatchEvent(new window.Event("scroll")); },
    pageStillScrolls() {
      const style = window.getComputedStyle(window.document.body);
      return style.overflow !== "hidden" && style.overflowY !== "hidden";
    }
  };
}

const NEWSLETTER = `<div id="nl" style="${FULL}"><div class="box"><h2>Subscribe to our newsletter</h2><input type="email" placeholder="Email address"><button>Sign up</button><button class="close">No thanks</button></div></div>`;

test("a newsletter overlay is removed after load and a locked page scrolls again", () => {
  const page = setup(`<article><p>Story</p></article>${NEWSLETTER}`, { locked: true });
  page.blocker.start();
  assert.equal(page.document.querySelector("#nl"), null);
  assert.ok(page.document.querySelector("article"), "the page content stays");
  assert.equal(page.pageStillScrolls(), true);
  assert.equal(page.blocker.removed(), 1);
});

test("an overlay added later by a script is removed, and a site that locks scrolling again is undone", async () => {
  const page = setup("<p>Story</p>");
  page.blocker.start();
  page.advance(4_000);
  page.document.body.insertAdjacentHTML("beforeend", `<div id="late" style="${FULL}">Join our mailing list<button>Sign up</button></div>`);
  page.document.body.style.overflow = "hidden";
  await page.flush();
  page.advance(500);
  await page.flush();
  assert.equal(page.document.querySelector("#late"), null);
  assert.equal(page.pageStillScrolls(), true);
  page.document.body.style.overflow = "hidden";
  await page.flush();
  assert.equal(page.pageStillScrolls(), true, "scrolling stays restored");
});

test("a modal box and its separate dark backdrop are both removed", () => {
  const page = setup(`<p>Story</p><div id="backdrop" style="${FULL} background: rgba(0,0,0,.6)"></div><div id="box" data-w="600" data-h="500" style="position: fixed; z-index: 100000; left: 200px; top: 100px;"><p>Disable your ad blocker to keep reading</p><button>I've turned it off</button></div>`, { locked: true });
  page.document.querySelector("#box").dataset.w = "1000";
  page.document.querySelector("#box").dataset.h = "400";
  page.blocker.start();
  assert.equal(page.document.querySelector("#box"), null);
  assert.equal(page.document.querySelector("#backdrop"), null);
});

test("a dialog the user opened with a click stays, and so does anything they type into", async () => {
  const page = setup(`<button id="open">Open</button>`);
  page.blocker.start();
  page.advance(2_000);
  page.click(page.document.querySelector("#open"));
  page.document.body.insertAdjacentHTML("beforeend", `<div id="mine" style="${FULL}"><p>Subscribe to our newsletter?</p><button>Sign up</button></div>`);
  await page.flush();
  page.advance(5_000);
  await page.flush();
  assert.ok(page.document.querySelector("#mine"), "opened right after a click");

  page.document.body.insertAdjacentHTML("beforeend", `<div id="typing" style="${FULL}"><p>Join our newsletter</p><input id="mail"><button>Sign up</button></div>`);
  await page.flush();
  page.click(page.document.querySelector("#mail"));
  page.advance(5_000);
  await page.flush();
  page.scroll();
  page.advance(500);
  await page.flush();
  assert.ok(page.document.querySelector("#typing"), "the user started using it");
});

test("a <dialog open> that appears by itself is removed, one opened by a click is kept", async () => {
  const page = setup(`<button id="b">Open</button>`);
  page.blocker.start();
  page.advance(3_000);
  page.document.body.insertAdjacentHTML("beforeend", `<dialog id="auto" open style="position: fixed; z-index: 50;">Subscribe to our newsletter <button>OK</button></dialog>`);
  page.document.querySelector("#auto").dataset.w = "1000";
  await page.flush();
  page.advance(500);
  await page.flush();
  assert.equal(page.document.querySelector("#auto"), null);

  page.advance(3_000);
  page.click(page.document.querySelector("#b"));
  page.document.body.insertAdjacentHTML("beforeend", `<dialog id="clicked" open style="position: fixed;" data-w="1000">Subscribe to our newsletter <button>OK</button></dialog>`);
  await page.flush();
  page.advance(4_000);
  await page.flush();
  assert.ok(page.document.querySelector("#clicked"));
});

test("cookie choices, video players, sign-in forms, page content and small boxes are never touched", () => {
  const page = setup(`
    <div id="cookie" style="${FULL}"><p>We use cookies. Subscribe to our newsletter too.</p><button>Accept</button></div>
    <div id="onetrust-consent-sdk" style="${FULL}"><p>Manage your choices</p><button>OK</button></div>
    <div id="player" style="${FULL}"><video></video><p>Subscribe for more videos</p></div>
    <div id="frame" style="${FULL}"><iframe src="https://www.youtube.com/embed/x"></iframe><p>Subscribe</p></div>
    <div id="login" style="${FULL}"><p>Sign in to continue reading</p><input type="email"><input type="password"><button>Sign in</button></div>
    <div id="corner" data-w="300" data-h="200" style="${FULL}">Subscribe to our newsletter</div>
    <div id="low" style="${FULL.replace("99999", "5")}">Subscribe to our newsletter</div>
    <div id="app" style="${FULL}"><nav>menu</nav><button>Subscribe</button></div>
    <div id="content" style="${FULL}"><main><p>Subscribe</p></main></div>
    <div id="splash" style="${FULL}"><svg></svg></div>
    <div id="hidden" style="${FULL} display: none;">Subscribe to our newsletter</div>
    <div id="static" style="position: static; z-index: 99999;">Subscribe to our newsletter</div>`);
  page.blocker.start();
  for (const id of ["cookie", "onetrust-consent-sdk", "player", "frame", "login", "corner", "low", "app", "content", "splash", "hidden", "static"]) {
    assert.ok(page.document.getElementById(id), `#${id} stays`);
  }
  assert.equal(page.blocker.removed(), 0);
});

test("a scroll lock alone changes nothing, and a full-screen page loader without text is left alone", () => {
  const page = setup(`<p>Story</p><div id="loader" style="${FULL}"></div>`, { locked: true });
  page.blocker.start();
  assert.ok(page.document.querySelector("#loader"), "a bare full-screen layer stays unless an overlay is removed with it");
  assert.equal(page.pageStillScrolls(), false, "no overlay was removed, so the site's own lock stays");

  const plain = setup(`<p>Story</p>`, { locked: true });
  plain.blocker.start();
  assert.equal(plain.pageStillScrolls(), false);
});

test("only things that appear within 15 s of load, or while scrolling, are removed", async () => {
  const page = setup("<p>Story</p>");
  page.blocker.start();
  page.advance(20_000);
  page.document.body.insertAdjacentHTML("beforeend", `<div id="slow" style="${FULL}">Subscribe to our newsletter<button>Sign up</button></div>`);
  await page.flush();
  page.advance(1_000);
  await page.flush();
  assert.ok(page.document.querySelector("#slow"), "late and nobody scrolled: left alone");
  page.scroll();
  page.document.body.insertAdjacentHTML("beforeend", `<div id="scrolled" style="${FULL}">Get the app<button>Download</button></div>`);
  await page.flush();
  page.advance(1_000);
  await page.flush();
  assert.equal(page.document.querySelector("#scrolled"), null, "appeared while scrolling");
});

test("Shield's allowlist for pop-ups, the setting, and Shield's own site switch turn the blocker off for a page", () => {
  const prefs = { overlayBlocker: true };
  const config = options => pageToolsConfig({ url: "https://news.example/a", prefs, site: "news.example", sessionSecret: "s", ...options });
  assert.equal(config().overlayBlocker, true);
  assert.equal(config({ prefs: { overlayBlocker: false } }).overlayBlocker, false);
  assert.equal(config({ popupAllowlist: ["news.example"] }).overlayBlocker, false);
  assert.equal(config({ popupAllowlist: ["other.example"] }).overlayBlocker, true);
  assert.equal(config({ blockerAllowlist: ["news.example"] }).overlayBlocker, false);
  assert.equal(pageToolsConfig({ url: "https://news.example/a", prefs: {}, site: "news.example", sessionSecret: "s" }).overlayBlocker, true, "on by default");
});
