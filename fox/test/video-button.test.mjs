import test from "node:test";
import assert from "node:assert/strict";

import { buttonPlacement, GEOMETRY_SOURCE, planVideoDownload, qualifiesForButton, visiblePart } from "../video-button.mjs";

const viewport = { width: 1280, height: 720 };
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const size = { width: 120, height: 34 };

test("only videos of at least 320x180 that are mostly on screen get a button", () => {
  assert.equal(qualifiesForButton(rect(100, 100, 640, 360), viewport), true);
  assert.equal(qualifiesForButton(rect(100, 100, 320, 180), viewport), true);
  assert.equal(qualifiesForButton(rect(100, 100, 319, 360), viewport), false);
  assert.equal(qualifiesForButton(rect(100, 100, 640, 179), viewport), false);
  assert.equal(qualifiesForButton(rect(0, 900, 640, 360), viewport), false, "scrolled out of view");
  assert.equal(qualifiesForButton(rect(100, -300, 640, 360), viewport), false, "mostly above the screen");
  assert.equal(qualifiesForButton(null, viewport), false);
});

test("the button sits in the top-right corner of the visible player", () => {
  assert.deepEqual(buttonPlacement(rect(100, 100, 640, 360), viewport, size), { left: 608, top: 112 });
  // Partly scrolled off the top: the corner of what shows.
  assert.deepEqual(buttonPlacement(rect(100, -100, 640, 360), viewport, size), { left: 608, top: 12 });
  // Wider than the window: the corner of the window.
  assert.deepEqual(buttonPlacement(rect(0, 0, 2000, 720), viewport, size), { left: 1148, top: 12 });
  // Under a title bar.
  assert.equal(buttonPlacement(rect(0, 0, 640, 360), viewport, size, 12, 44).top, 56);
  assert.equal(buttonPlacement(rect(2000, 0, 640, 360), viewport), null);
});

test("it never leaves the video even when little of it shows", () => {
  const place = buttonPlacement(rect(100, 700, 640, 360), viewport, size);
  assert.ok(place.top >= 700 && place.top <= 720, JSON.stringify(place));
  assert.equal(visiblePart(rect(100, 700, 640, 360), viewport).height, 20);
});

test("the placement code can travel to the page preload as text", () => {
  const { qualifiesForButton: qualifies, buttonPlacement: place } = new Function(GEOMETRY_SOURCE)();
  assert.equal(qualifies(rect(100, 100, 640, 360), viewport), true);
  assert.deepEqual(place(rect(100, 100, 640, 360), viewport, size), { left: 608, top: 112 });
});

test("plain video files are saved directly; video sites and streams use the video downloader", () => {
  assert.deepEqual(planVideoDownload({ source: "https://files.example/clips/a.mp4?x=1", onVideoSite: false }), { mode: "direct", url: "https://files.example/clips/a.mp4?x=1" });
  assert.deepEqual(planVideoDownload({ source: "https://files.example/a.mp4", onVideoSite: true }), { mode: "finder" });
  assert.deepEqual(planVideoDownload({ source: "blob:https://files.example/1234", onVideoSite: false }), { mode: "finder" });
  assert.deepEqual(planVideoDownload({ source: "https://files.example/stream.m3u8", onVideoSite: false }), { mode: "finder" });
  assert.deepEqual(planVideoDownload({ source: "", onVideoSite: false }), { mode: "finder" });
  assert.deepEqual(planVideoDownload({ source: "file:///c:/a.mp4", onVideoSite: false }), { mode: "finder" });
});
