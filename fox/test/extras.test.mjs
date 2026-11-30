import test from "node:test";
import assert from "node:assert/strict";

import { AUTO_REFRESH_CHOICES, createAutoRefresher, refreshLabel, validRefreshSeconds } from "../auto-refresh.mjs";
import { buildContextMenuTemplate } from "../context-menu.mjs";
import { IMAGE_SEARCH_ENGINES, imageSearchUrl, validImageSearchEngine } from "../image-search.mjs";
import { formatJson, isJsonContentType, JSON_VIEWER_SOURCE, jsonPath, jsonSummary, parseJsonText } from "../json-viewer.mjs";
import { ARCHIVE_ERROR_KINDS, isMissingStatus, waybackUrl } from "../wayback.mjs";

test("the Wayback address asks for the latest copy of the whole address", () => {
  assert.equal(waybackUrl("https://example.com/a/b?x=1#frag"), "https://web.archive.org/web/2/https://example.com/a/b?x=1");
  assert.equal(waybackUrl("http://example.com"), "https://web.archive.org/web/2/http://example.com/");
});

test("the Wayback address is only for ordinary web pages, and not for archive pages", () => {
  for (const value of ["file:///C:/x.html", "about:blank", "chrome://settings", "javascript:1", "", "nonsense", "https://web.archive.org/web/2/https://a.example/", "https://archive.org/details/x"]) {
    assert.equal(waybackUrl(value), null, value);
  }
});

test("404 and 410 are the missing-page statuses; load failures that offer a copy exclude offline and certificate problems", () => {
  assert.deepEqual([404, 410, 403, 500, 200].map(isMissingStatus), [true, true, false, false, false]);
  assert.ok(ARCHIVE_ERROR_KINDS.includes("dns") && !ARCHIVE_ERROR_KINDS.includes("offline") && !ARCHIVE_ERROR_KINDS.includes("certificate"));
});

test("image search addresses for both engines, web images only", () => {
  assert.equal(imageSearchUrl("lens", "https://img.example/a b.png"), "https://lens.google.com/uploadbyurl?url=https%3A%2F%2Fimg.example%2Fa%2520b.png");
  assert.equal(imageSearchUrl("bing", "https://img.example/a.png"), "https://www.bing.com/images/search?view=detailv2&iss=sbi&q=imgurl:https%3A%2F%2Fimg.example%2Fa.png");
  assert.equal(imageSearchUrl("lens", "data:image/png;base64,AAAA"), null);
  assert.equal(imageSearchUrl("lens", "blob:https://x/1"), null);
  assert.deepEqual(IMAGE_SEARCH_ENGINES.map(([id]) => id), ["lens", "bing"]);
  assert.ok(validImageSearchEngine("bing") && !validImageSearchEngine("yandex"));
});

test("the right-click menu offers archive, image search and QR items only when asked", () => {
  const actions = { openTab() {}, copyText() {}, copyImageAt() {}, downloadLink() {}, back() {}, forward() {}, reload() {}, edit() {}, find() {}, reader() {}, downloadAllLinks() {}, search() {}, viewArchived() {}, searchImage() {}, showQr() {} };
  const labels = (params, options) => buildContextMenuTemplate(params, options, actions).map(item => item.label).filter(Boolean);
  const page = { pageURL: "https://example.com/story" };
  assert.ok(labels(page, { archive: true, qr: true }).includes("View archived copy"));
  assert.ok(labels(page, { archive: true, qr: true }).includes("QR code for this page"));
  assert.ok(!labels(page, {}).includes("View archived copy"));
  assert.ok(!labels(page, {}).includes("QR code for this page"));
  assert.ok(!labels({ pageURL: "file:///x.html" }, { archive: true, qr: true }).includes("View archived copy"));
  const image = { mediaType: "image", srcURL: "https://img.example/a.png", pageURL: "https://example.com/" };
  assert.ok(labels(image, { imageSearch: "lens" }).includes("Search image with Google Lens"));
  assert.ok(labels(image, { imageSearch: "bing" }).includes("Search image with Bing Visual Search"));
  assert.ok(!labels(image, { imageSearch: null }).some(label => label.startsWith("Search image")));
  assert.ok(!labels({ mediaType: "image", srcURL: "data:image/png;base64,AA" }, { imageSearch: "lens" }).some(label => label.startsWith("Search image")));
  assert.ok(labels({ linkURL: "https://example.com/x" }, { archive: true, qr: true }).includes("View archived copy of link"));
});

test("JSON content types", () => {
  for (const type of ["application/json", "application/json; charset=utf-8", "application/vnd.api+json", "text/json", "APPLICATION/JSON"]) assert.ok(isJsonContentType(type), type);
  for (const type of ["text/html", "application/javascript", "application/jsonp", "", undefined]) assert.ok(!isJsonContentType(type), String(type));
});

test("JSON parsing: values, a byte-order mark, errors, empty and oversize bodies", () => {
  assert.deepEqual(parseJsonText('{"a":[1,2,{"b":null}]}'), { ok: true, value: { a: [1, 2, { b: null }] } });
  assert.deepEqual(parseJsonText("\uFEFF  [true]  "), { ok: true, value: [true] });
  assert.equal(parseJsonText("42").value, 42);
  const bad = parseJsonText("{oops");
  assert.equal(bad.ok, false);
  assert.ok(bad.error.length > 0);
  assert.equal(parseJsonText("   ").ok, false);
  assert.equal(parseJsonText("[1,2,3]", 3).tooLarge, true);
});

test("JSON summaries and paths", () => {
  assert.equal(jsonSummary([1, 2]), "2 items");
  assert.equal(jsonSummary([1]), "1 item");
  assert.equal(jsonSummary({ a: 1, b: 2, c: 3 }), "3 keys");
  assert.equal(jsonSummary({ a: 1 }), "1 key");
  assert.equal(jsonSummary("text"), "");
  assert.equal(jsonSummary(null), "");
  assert.equal(jsonPath([]), "$");
  assert.equal(jsonPath(["users", 0, "first name", "id"]), '$.users[0]["first name"].id');
  assert.equal(formatJson({ a: [1] }), '{\n  "a": [\n    1\n  ]\n}');
});

test("the viewer's parser runs from its source text in the page", () => {
  const helpers = new Function(JSON_VIEWER_SOURCE)();
  assert.deepEqual(helpers.parseJsonText('{"x":1}'), parseJsonText('{"x":1}'));
  assert.equal(helpers.jsonPath(["a", 1]), "$.a[1]");
  assert.equal(helpers.jsonSummary([1, 2, 3]), "3 items");
});

test("auto-refresh choices and labels", () => {
  assert.deepEqual(AUTO_REFRESH_CHOICES.map(refreshLabel), ["30 s", "1 min", "5 min", "15 min"]);
  assert.equal(refreshLabel(0), "Off");
  assert.ok(validRefreshSeconds(0) && validRefreshSeconds(300) && !validRefreshSeconds(45) && !validRefreshSeconds("30"));
});

test("a tab reloads on its interval, stops when switched off, and is forgotten when it closes", () => {
  const timers = new Map();
  let next = 1;
  const reloaded = [];
  const changes = [];
  const open = new Set(["a", "b"]);
  const refresher = createAutoRefresher({
    check: id => (open.has(id) ? id !== "b" : "gone"),
    reload: id => reloaded.push(id),
    onChange: (id, seconds) => changes.push([id, seconds]),
    setTimer: run => { const id = next++; timers.set(id, { run, ms: 0 }); return id; },
    clearTimer: id => timers.delete(id)
  });
  assert.equal(refresher.seconds("a"), 0);
  assert.equal(refresher.start("a", 45), false);
  assert.ok(refresher.start("a", 30));
  assert.equal(refresher.seconds("a"), 30);
  assert.equal(timers.size, 1);
  [...timers.values()][0].run();
  assert.deepEqual(reloaded, ["a"]);
  // Changing the interval replaces the timer.
  refresher.start("a", 300);
  assert.equal(timers.size, 1);
  assert.equal(refresher.seconds("a"), 300);
  // A tab that can't be refreshed right now is skipped, not stopped.
  refresher.start("b", 60);
  [...timers.values()][1].run();
  assert.deepEqual(reloaded, ["a"]);
  assert.equal(refresher.seconds("b"), 60);
  refresher.start("a", 0);
  assert.equal(refresher.seconds("a"), 0);
  assert.equal(timers.size, 1);
  // A closed tab's timer stops by itself.
  open.delete("b");
  [...timers.values()][0].run();
  assert.equal(timers.size, 0);
  assert.deepEqual(changes.at(-1), ["b", 0]);
});
