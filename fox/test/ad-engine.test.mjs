import assert from "node:assert/strict";
import test from "node:test";

import { askingFrameUrl, buildAdEngine, createAdMatcher, readAdEngine } from "../ad-engine.mjs";
import { siteOf } from "../content-blocker.mjs";

const matcher = (rules, trackers = "") => createAdMatcher(readAdEngine(buildAdEngine([{ text: rules }, { text: trackers, trackers: true }])), { siteOf });
const PAGE = "https://news.example.com/story";
const ask = (match, url, { type = "script", page = PAGE, frame } = {}) => match.judge({ url, pageUrl: page, frameUrl: frame, resourceType: type });

test("blocks by path, which the old matcher couldn't", () => {
  const match = matcher("/banner/ads.js\n||cdn.example.net/sponsor/");
  assert.equal(ask(match, "https://any.example.org/banner/ads.js").category, "ads");
  assert.equal(ask(match, "https://cdn.example.net/sponsor/a.png", { type: "image" }).category, "ads");
  assert.equal(ask(match, "https://cdn.example.net/player.js").category, null);
});

test("an exception lets its own request through, and $important overrules exceptions", () => {
  const match = matcher("||ads.example.net^\n@@||ads.example.net/player.js\n||worse.example.net^$important\n@@||worse.example.net^");
  assert.equal(ask(match, "https://ads.example.net/a.js").category, "ads");
  const allowed = ask(match, "https://ads.example.net/player.js");
  assert.equal(allowed.category, null);
  assert.equal(allowed.excepted, true);
  assert.equal(ask(match, "https://worse.example.net/a.js").category, "ads");
});

test("$badfilter takes a rule out", () => {
  assert.equal(ask(matcher("||ads.example.net^\n||ads.example.net^$badfilter"), "https://ads.example.net/a.js").category, null);
});

test("a very long address doesn't hold everything up, and is still blocked by its host", () => {
  // A pattern like the ones in EasyList, whose time grows with the square of the address's length.
  const match = matcher("/^https?:\\/\\/.*\\/.*sw[0-9._].*/$script\n||ads.example.net^");
  const long = "/".repeat(60_000);
  const from = performance.now();
  assert.equal(ask(match, `https://any.example.org/${long}`).category, null);
  assert.equal(ask(match, "https://any.example.org/a.js", { page: `https://news.example.com/${long}` }).category, null);
  assert.ok(performance.now() - from < 1000, `took ${Math.round(performance.now() - from)} ms`);
  assert.equal(ask(match, `https://ads.example.net/${long}`).category, "ads");
});

test("rules for one site apply on that site only", () => {
  const match = matcher("||cdn.example.net^$domain=news.example.com\n||img.example.net^$domain=~news.example.com");
  assert.equal(ask(match, "https://cdn.example.net/a.js").category, "ads");
  assert.equal(ask(match, "https://cdn.example.net/a.js", { page: "https://other.example.org/" }).category, null);
  assert.equal(ask(match, "https://img.example.net/a.js").category, null);
});

test("rules from the tracker lists count as trackers", () => {
  const match = matcher("||ads.example.net^", "||count.example.net^\n/pixel/track?");
  assert.equal(ask(match, "https://ads.example.net/a.js").category, "ads");
  assert.equal(ask(match, "https://count.example.net/a.js").category, "trackers");
  assert.equal(ask(match, "https://any.example.org/pixel/track?x=1", { type: "image" }).category, "trackers");
});

test("never blocks a page itself, or a request to the page's own site", () => {
  const match = matcher("||example.com^\n||ads.example.net^\n/ads/");
  assert.equal(ask(match, "https://ads.example.net/", { type: "mainFrame" }).category, null);
  assert.equal(ask(match, "https://static.example.com/ads/a.js").category, null);
});

test("a whole-page exception switches blocking off for that page only", () => {
  const match = matcher("||ads.example.net^\n@@||news.example.com^$document\n@@||plain.example.com^");
  assert.equal(ask(match, "https://ads.example.net/a.js").category, null);
  assert.equal(ask(match, "https://ads.example.net/a.js", { page: "https://other.example.org/" }).category, "ads");
  // An exception without $document is about requests to that host, not about its pages.
  assert.equal(ask(match, "https://ads.example.net/a.js", { page: "https://plain.example.com/" }).category, "ads");
});

test("uses the address of the frame that asks, and the page's when the frame has none", () => {
  const match = matcher("||cdn.example.net^$domain=player.example.org");
  assert.equal(ask(match, "https://cdn.example.net/a.js", { frame: "https://player.example.org/embed" }).category, "ads");
  assert.equal(ask(match, "https://cdn.example.net/a.js", { frame: "about:srcdoc" }).category, null);
  assert.equal(ask(match, "https://cdn.example.net/a.js", { page: "https://player.example.org/", frame: "about:blank" }).category, "ads");
  assert.equal(ask(match, "https://cdn.example.net/a.js", { page: "https://player.example.org/" }).category, "ads");
});

test("each kind of request Electron reports reaches the rules for it", () => {
  const kinds = { subFrame: "subdocument", stylesheet: "stylesheet", script: "script", image: "image", font: "font", object: "object", xhr: "xmlhttprequest", ping: "ping", media: "media", webSocket: "websocket", other: "other", cspReport: "other" };
  for (const [type, option] of Object.entries(kinds)) {
    const url = type === "webSocket" ? "wss://x.example.net/a" : "https://x.example.net/a";
    assert.equal(ask(matcher(`||x.example.net^$${option}`), url, { type }).category, "ads", type);
    assert.equal(ask(matcher(`||x.example.net^$~${option}`), url, { type }).category, null, `not ${type}`);
  }
});

test("rules the engine misreads can't block innocent requests", () => {
  // Read whole as one pattern, this uBlock rule matched every address with "de" in it.
  const match = matcher("/^https:\\/\\/[0-9a-z]{6,12}\\.(?:com|de|in)(?:\\/[a-z]{2,10}){1,3}(?:\\?id=\\d+)?$/$script,xhr,3p,match-case,from=~edu|~gov,to=com|de|in,ipaddress=/^64\\.120\\.116\\.15[34]$/");
  assert.equal(ask(match, "https://cdn.example.net/includes/player.js").category, null);
  assert.equal(match.size, 0);
});

test("an address it can't read is let through", () => {
  const match = matcher("/ads/");
  for (const url of ["", "nonsense", "data:text/plain,/ads/", "blob:https://a.example.net/ads/", undefined]) assert.equal(ask(match, url).category, null);
  assert.equal(ask(match, "https://a.example.net/ads/x", { page: "fox://newtab" }).category, null);
});

test("says where generic hiding rules must stay off", () => {
  const match = matcher("@@||a.example.com^$generichide\n@@||b.example.com^$elemhide\n@@||c.example.com^$specifichide\n@@||d.example.com^$document");
  const hiding = host => match.hidingFor(`https://${host}.example.com/`);
  assert.deepEqual(hiding("a"), { generic: false, specific: true });
  assert.deepEqual(hiding("b"), { generic: false, specific: false });
  assert.deepEqual(hiding("c"), { generic: true, specific: false });
  assert.deepEqual(hiding("d"), { generic: false, specific: false });
  assert.deepEqual(hiding("e"), { generic: true, specific: true });
});

test("saved bytes from another version, or damaged ones, are refused", () => {
  const bytes = buildAdEngine([{ text: "||ads.example.net^" }]);
  assert.ok(readAdEngine(bytes));
  const older = Uint8Array.from(bytes);
  older[0] ^= 1;
  assert.equal(readAdEngine(older), null);
  const damaged = Uint8Array.from(bytes);
  damaged[Math.floor(damaged.length / 2)] ^= 255;
  assert.equal(readAdEngine(damaged), null);
  assert.equal(readAdEngine(bytes.slice(0, -10)), null);
  assert.equal(readAdEngine(new Uint8Array()), null);
});

test("finds the address of the frame that asks for something", () => {
  const page = { url: "https://page.example.com/", parent: null };
  const inner = { url: "https://player.example.org/embed", parent: page };
  assert.equal(askingFrameUrl({ resourceType: "script", frame: inner }), "https://player.example.org/embed");
  // A frame that is being opened still has its old address; the one around it asked for it.
  assert.equal(askingFrameUrl({ resourceType: "subFrame", frame: inner }), "https://page.example.com/");
  // Frames without an address of their own belong to the nearest one that has.
  assert.equal(askingFrameUrl({ resourceType: "image", frame: { url: "about:srcdoc", parent: inner } }), "https://player.example.org/embed");
  assert.equal(askingFrameUrl({ resourceType: "image", frame: null }), "");
  assert.equal(askingFrameUrl({ resourceType: "image", get frame() { throw new Error("Render frame was disposed"); } }), "");
});
