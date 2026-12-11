import test from "node:test";
import assert from "node:assert/strict";

import { cleanFilmReport, FILM_SOURCE, FILM_STYLE, pickFilmFrame, pickFilmVideo } from "../film-mode.mjs";

const viewport = { width: 1280, height: 720 };
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });

test("the film is the playing video, else the largest visible one of at least 320x180", () => {
  const small = { id: "small", rect: rect(0, 0, 300, 170), playing: true };
  const big = { id: "big", rect: rect(0, 0, 960, 540), playing: false };
  const playing = { id: "playing", rect: rect(0, 600, 640, 360), playing: true };
  assert.equal(pickFilmVideo([small, big, playing], viewport).id, "playing", "playing beats a bigger paused video");
  assert.equal(pickFilmVideo([small, big], viewport).id, "big", "a playing video under 320x180 (an ad preview) does not count");
  assert.equal(pickFilmVideo([small], viewport), null);
  assert.equal(pickFilmVideo([], viewport), null);
  assert.equal(pickFilmVideo(undefined, viewport), null);
});

test("a paused video must be mostly on screen; a playing one may be scrolled away", () => {
  const below = { id: "below", rect: rect(0, 2000, 640, 360), playing: false };
  const half = { id: "half", rect: rect(0, 540, 640, 360), playing: false };
  assert.equal(pickFilmVideo([below], viewport), null);
  assert.equal(pickFilmVideo([half], viewport).id, "half", "half on screen is enough");
  assert.equal(pickFilmVideo([{ ...below, playing: true }], viewport).id, "below");
  assert.equal(pickFilmVideo([{ ...half, hidden: true }], viewport), null, "a video hidden by the page is skipped");
});

test("the frame with the playing video wins, else the frame with the largest video", () => {
  const reports = [
    { key: "1:1", available: true, playing: false, area: 900_000 },
    { key: "2:5", available: true, playing: true, area: 200_000 },
    { key: "3:7", available: false, playing: false, area: 0 }
  ];
  assert.equal(pickFilmFrame(reports), "2:5");
  assert.equal(pickFilmFrame(reports.map(item => ({ ...item, playing: false }))), "1:1");
  assert.equal(pickFilmFrame([{ key: "3:7", available: false, area: 0 }]), null);
  assert.equal(pickFilmFrame([]), null);
});

test("frame reports are cleaned before the main process uses them", () => {
  assert.deepEqual(cleanFilmReport({ available: true, playing: true, area: 230400.4 }), { available: true, playing: true, area: 230400 });
  assert.deepEqual(cleanFilmReport({ available: true, playing: true, area: "lots" }), { available: false, playing: false, area: 0 });
  assert.deepEqual(cleanFilmReport({ available: false, playing: true, area: 5 }), { available: false, playing: false, area: 0 });
  assert.deepEqual(cleanFilmReport(null), { available: false, playing: false, area: 0 });
  assert.equal(cleanFilmReport({ available: true, area: 1e12 }).area, 1e9);
});

test("the preload copy of the picker is the same code, self-contained", () => {
  const film = new Function(FILM_SOURCE)();
  assert.equal(film.FILM_STYLE, FILM_STYLE);
  const big = { id: "big", rect: rect(0, 0, 960, 540), playing: false };
  assert.equal(film.pickFilmVideo([big], viewport).id, "big");
  assert.match(FILM_STYLE, /position: fixed !important;/u);
  assert.match(FILM_STYLE, /object-fit: contain !important;/u);
});
