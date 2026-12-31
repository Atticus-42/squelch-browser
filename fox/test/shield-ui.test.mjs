import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { REJECT_COOKIES_SCRIPT } from "../site-tools.mjs";
import { installShield } from "../ui/shield-popover.mjs";
import { normalizeStatistics, recordStatistic, statisticsReport } from "../shield-stats.mjs";

const html = name => readFileSync(new URL(`../ui/${name}.html`, import.meta.url), "utf8");
const tick = () => new Promise(resolve => setTimeout(resolve, 20));

test("popover supports keyboard dismissal, focus trapping, correct domains and allowlist action", async t => {
  const dom = new JSDOM(html("index"), { url: "file:///fox/ui/index.html" });
  const oldDocument = globalThis.document;
  globalThis.document = dom.window.document;
  t.after(() => { globalThis.document = oldDocument; dom.window.close(); });
  const { document, KeyboardEvent, MouseEvent } = dom.window;
  const actions = []; const overlays = [];
  const controller = installShield({ toggleSiteBlocking: id => actions.push(id), runCommand: name => actions.push(name) }, (...args) => overlays.push(args));
  const tab = { id: "one", url: "https://news.example/article", blockingSite: "news.example", shield: { document: 1, enabled: true, blockerReady: true, blockingEnabled: true, counts: { trackers: 2, ads: 1, consent: 1, cookies: 1 }, domains: [{ domain: "tracker.example", total: 2 }], fingerprint: true, cookieBanners: true, httpsOnly: true, gpc: true } };
  const $ = selector => document.querySelector(selector);
  $("#shield").hidden = false;
  controller.update(tab); $("#shield").click();
  assert.equal($("#shield-layer").hidden, false);
  assert.equal($("#shield-title").textContent, "news.example");
  assert.equal(document.activeElement, $("#shield-close"));
  assert.match($("#shield-categories").textContent, /Fingerprinting attemptsNot measured/);
  assert.match($("#shield-domains").textContent, /tracker.example \(2\)/);
  assert.match($("#shield-connection").textContent, /HTTPS/);
  assert.equal($("#shield-status").textContent, "Ad and tracker blocking is active.");
  controller.update({ ...tab, shield: { ...tab.shield, basicRules: true } });
  assert.equal($("#shield-status").textContent, "Ad and tracker blocking is active with basic rules for now. Some ads may get through.");
  controller.update(tab);
  $("#shield-report").focus();
  $("#shield-report").dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
  assert.equal(document.activeElement, $("#shield-close"));
  $("#shield-close").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  assert.equal($("#shield-layer").hidden, true);
  assert.equal(document.activeElement, $("#shield"));
  $("#shield").click(); $("#shield-toggle").click(); await tick();
  assert.deepEqual(actions, ["one"]);
  $("#shield").click(); $("#shield-report").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  assert.deepEqual(actions, ["one", "privacy-report"]);
  $("#shield").click(); controller.update({ ...tab, shield: { ...tab.shield, document: 2 } });
  assert.equal($("#shield-layer").hidden, true, "navigation dismisses stale details");
  assert.ok(overlays.some(args => args[0] === "shield" && args[1] === true));
});

test("cookie measurements require observed closure, deduplicate, and exclude scroll unlocks", async t => {
  const dom = new JSDOM('<div id="cookie-banner"><button>Reject all</button></div>', { runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const { document } = dom.window;
  // Supply layout observations that a browser normally provides.
  Object.defineProperty(dom.window.HTMLElement.prototype, "getClientRects", { value() { return this.isConnected && this.style.display !== "none" ? [{}] : []; } });
  Object.defineProperty(dom.window.HTMLElement.prototype, "offsetParent", { get() { return this.isConnected && this.style.display !== "none" ? document.body : null; } });
  const banner = document.querySelector("#cookie-banner");
  const button = document.querySelector("button");
  assert.equal((await dom.window.eval(REJECT_COOKIES_SCRIPT)).closed, 0, "click alone is not a closure");
  button.onclick = () => { banner.hidden = true; banner.style.display = "none"; };
  assert.equal((await dom.window.eval(REJECT_COOKIES_SCRIPT)).closed, 1);
  assert.equal((await dom.window.eval(REJECT_COOKIES_SCRIPT)).closed, 0);
  banner.style.display = "block"; banner.hidden = false;
  assert.equal((await dom.window.eval(REJECT_COOKIES_SCRIPT)).closed, 0, "same banner is counted only once");
  banner.style.position = "fixed"; document.body.style.overflow = "hidden";
  assert.equal((await dom.window.eval(REJECT_COOKIES_SCRIPT)).closed, 0, "hidden banner and scroll unlock add no closure");
});

test("report presents matching chart and table, safe domain text, and reset flow", async t => {
  const dom = new JSDOM(html("shield"), { url: "file:///fox/ui/shield.html", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const state = normalizeStatistics();
  recordStatistic(state, { category: "trackers", domain: "tracker.example" });
  let resets = 0;
  dom.window.foxShield = { report: async () => ({ ...statisticsReport(state), privateTheme: true }), reset: async () => { resets++; state.days = {}; state.domains = {}; return { ok: true }; } };
  dom.window.eval(readFileSync(new URL("../ui/shield.mjs", import.meta.url), "utf8"));
  await tick();
  const $ = selector => dom.window.document.querySelector(selector);
  assert.equal(dom.window.document.querySelectorAll("#daily tr").length, 14);
  assert.equal(dom.window.document.querySelectorAll("#activity rect").length, 14);
  assert.equal($("#daily tr:last-child td:nth-child(5)").textContent, "1");
  assert.match($("#domains").textContent, /tracker.example/);
  assert.equal(dom.window.document.body.classList.contains("private"), true);
  $("#reset-dialog").returnValue = "reset";
  $("#reset-dialog").dispatchEvent(new dom.window.Event("close")); await tick();
  assert.equal(resets, 1);
  assert.equal($("#status").textContent, "Statistics reset.");
  assert.equal($("#daily tr:last-child td:nth-child(5)").textContent, "0");
});
