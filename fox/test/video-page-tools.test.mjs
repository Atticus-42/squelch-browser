import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { createWatchProgress } from "../watch-progress.mjs";

// The video tools live inside the sandboxed preload (it can't import files). Each part is cut out by the
// comments around it and run against a JSDOM page, with stand-ins for the player and for Squelch.
const source = readFileSync(new URL("../preload-page-tools.cjs", import.meta.url), "utf8");
const part = (from, to) => {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from} is in the preload`);
  return source.slice(start, end);
};
const INPUT = "/* When the person last pressed";
const SEALED = part("/* sealed-videos:start */", "/* sealed-videos:end */");
const RESUME = SEALED + part("/* Resume where you stopped:", "/* Scroll to top:");
const YOUTUBE = part("/* YouTube, second line of defence:", "/* Backspace goes back");
const inputTracker = source.includes(INPUT) ? part(INPUT, "/* YouTube, second line of defence:") : "let lastInputAt = 0;";

const URL_A = "https://films.example/watch?ep=1";
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

function run(t, block, { url, body, config, ipcRenderer = {} }) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  const { window } = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { url });
  // Real key and mouse presses are "trusted", which a script can't make: this hands them to the listeners.
  const listeners = [];
  const add = window.addEventListener.bind(window);
  window.addEventListener = (name, run, options) => { listeners.push([name, run]); add(name, run, options); };
  const press = (name = "pointerdown") => { for (const [type, run] of listeners) if (type === name) run({ isTrusted: true, type: name, buttons: 1 }); };
  const names = ["config", "isTop", "window", "document", "location", "HTMLVideoElement", "MutationObserver", "Event", "innerWidth", "innerHeight", "ipcRenderer", "fullscreenHosts", "syncFullscreenHosts", "whenReady"];
  new Function(...names, `${inputTracker}\n${block}`)(config, true, window, window.document, window.location, window.HTMLVideoElement, window.MutationObserver, window.Event,
    1000, 800, { on() {}, ...ipcRenderer }, new Set(), () => {}, ready => ready());
  return { window, document: window.document, press, tick: ms => { for (let left = ms; left > 0; left -= 100) t.mock.timers.tick(Math.min(100, left)); } }; // small steps: the mocked clock jumps to the end of each
}

// A film page wired to a real store, with a player whose time moves only when told to.
function filmPage(t, { savedAt = 4320, duration = 7200, open = null } = {}) {
  const store = createWatchProgress({ filePath: null });
  if (savedAt) store.record({ url: URL_A, title: "Film", position: savedAt, duration });
  const page = run(t, RESUME, {
    url: URL_A, body: "<video></video>", config: { resumeVideos: true, testing: true },
    ipcRenderer: {
      send: (_channel, data) => store.record({ url: URL_A, title: "Film", ...data }),
      invoke: async () => { const saved = store.get(URL_A); return saved && open ? { ...saved, open } : saved; }
    }
  });
  const video = page.document.querySelector("video");
  let time = 0;
  let from = 0;
  const state = { duration, paused: true };
  const fire = name => video.dispatchEvent(new page.window.Event(name));
  Object.defineProperties(video, {
    duration: { get: () => state.duration }, paused: { get: () => state.paused },
    currentTime: { get: () => time, set: value => { time = from = value; fire("seeking"); } },
    played: { get: () => ({ length: 1, start: () => from, end: () => time }) }
  });
  video.getBoundingClientRect = () => ({ left: 0, top: 0, bottom: 360, right: 640, width: 640, height: 360 });
  const root = () => page.document.querySelector("squelch-resume-prompt")?.shadowRoot ?? null;
  return {
    ...page, store, video, fire, root,
    place: () => store.get(URL_A)?.position ?? null,
    button: id => root().querySelector(`#${id}`),
    async load({ length = duration, at = 0 } = {}) { time = from = at; state.duration = length; fire("loadedmetadata"); await settle(); },
    play() { state.paused = false; fire("play"); },
    pause() { state.paused = true; fire("pause"); },
    watch(seconds) { for (let i = 0; i < seconds; i++) { time++; page.tick(1000); } },
    async gone() { page.tick(1000); await settle(); return root() === null; }
  };
}

test("a film that plays by itself from the start keeps the later saved place, and the offer stays", async t => {
  const film = filmPage(t);
  await film.load();
  film.play();
  film.watch(60);
  film.pause();
  assert.equal(film.place(), 4320, "a minute from the start does not replace 1:12:00");
  assert.ok(film.root(), "the offer is still there after a minute");
  film.button("resume").click();
  assert.equal(film.video.currentTime, 4320);
  assert.ok(await film.gone());
  film.play();
  film.watch(20);
  assert.equal(film.place(), 4340, "watching on from the resumed place moves it");
});

test("watching on for five minutes settles it: a rewatch takes over and the offer goes", async t => {
  const film = filmPage(t);
  await film.load();
  film.play();
  film.watch(290);
  assert.equal(film.place(), 4320);
  film.watch(30);
  assert.ok(film.place() >= 300 && film.place() <= 320, String(film.place()));
  assert.ok(await film.gone());
});

test("Start over goes to the beginning and drops the old place", async t => {
  const film = filmPage(t);
  await film.load();
  film.play();
  film.watch(40);
  film.button("start-over").click();
  assert.equal(film.video.currentTime, 0);
  assert.equal(film.place(), null);
  assert.ok(await film.gone());
  film.watch(50);
  assert.ok(film.place() >= 40 && film.place() <= 50, "and the new viewing is saved from there");
});

for (const [open, at, kept] of [["over", 0, null], ["resume", 4400, 4320]]) {
  test(`"${open}" chosen beforehand, when the site has already gone to its own later place`, async t => {
    const film = filmPage(t, { open });
    await film.load({ at: 4400 });
    assert.equal(film.video.currentTime, at);
    assert.equal(film.place(), kept);
    assert.equal(film.root(), null);
  });
}

test("the person's own seek counts as choosing; a seek by the site does not", async t => {
  const film = filmPage(t);
  await film.load();
  film.play();
  film.watch(5);
  film.video.currentTime = 100;
  film.watch(20);
  assert.equal(film.place(), 4320, "the site moved the video");
  assert.ok(film.root());
  film.press();
  film.video.currentTime = 900;
  film.watch(20);
  assert.ok(film.place() >= 900 && film.place() < 930, String(film.place()));
  assert.ok(await film.gone());
});

test("the press that starts playback is not a seek, even when the player then moves the video", async t => {
  const film = filmPage(t);
  await film.load();
  film.press();
  film.tick(5);
  film.play();
  film.video.currentTime = 40;
  film.watch(20);
  assert.equal(film.place(), 4320);
});

test("another video at the same address is saved straight away", async t => {
  const film = filmPage(t);
  await film.load({ length: 2700 });
  assert.equal(film.root(), null, "no offer for a different video");
  film.play();
  film.watch(40);
  assert.equal(film.place(), 40);
});

test("the offer shrinks to a small button, opens again on focus, and is announced", async t => {
  const film = filmPage(t);
  await film.load();
  const status = film.root().querySelector("[role=status]");
  assert.equal(status.textContent, "", "the region is there before its text");
  film.tick(300);
  assert.match(status.textContent, /1:12:00.*Resume.*Start over/u);
  film.tick(12_000);
  assert.equal(film.button("start-over").style.display, "none");
  assert.equal(film.button("resume").getAttribute("aria-label"), "Resume from 1:12:00");
  film.button("resume").focus();
  assert.equal(film.button("start-over").style.display, "");
  film.tick(10_000);
  assert.equal(film.button("start-over").style.display, "", "it does not shrink under the focus");
});

test("the offer goes when the player loads another video or passes the saved place", async t => {
  const film = filmPage(t, { savedAt: 60 });
  await film.load();
  assert.ok(film.root());
  film.fire("emptied");
  assert.ok(await film.gone());
  await film.load();
  assert.ok(film.root(), "a new load gets a new offer");
  film.play();
  film.watch(58);
  assert.ok(await film.gone());
});

const WARNING = "<ytd-enforcement-message-view-model></ytd-enforcement-message-view-model>";
function youtube(t, extra = "") {
  const page = run(t, YOUTUBE, { url: "https://www.youtube.com/watch?v=abc", body: `<div id="movie_player"><video></video></div>${extra}`, config: { youtubeAds: true } });
  const video = page.document.querySelector("video");
  let paused = false;
  let plays = 0;
  const set = value => { paused = value; video.dispatchEvent(new page.window.Event(value ? "pause" : "play")); };
  Object.defineProperty(video, "paused", { get: () => paused });
  video.play = async () => { plays++; set(false); };
  return { ...page, pause: () => set(true), paused: () => paused, plays: () => plays, warn: () => page.document.body.insertAdjacentHTML("beforeend", WARNING) };
}

test("YouTube's anti-adblock popup: the video resumes once, and a later pause is left alone", t => {
  const page = youtube(t);
  page.warn();
  page.pause();
  page.tick(1000);
  assert.equal(page.paused(), false, "resumed after the popup");
  page.pause();
  page.tick(5000);
  assert.equal(page.paused(), true, "paused again while the popup's element is still in the page");
  assert.equal(page.plays(), 1);
});

test("a pause long after the popup, or by the person, is never undone", t => {
  const page = youtube(t);
  page.warn();
  page.tick(20_000);
  page.pause();
  page.tick(3000);
  assert.equal(page.plays(), 0, "long after");
  page.document.querySelector("ytd-enforcement-message-view-model").remove();
  page.tick(1000);
  page.warn();
  page.press("keydown");
  page.pause();
  page.tick(3000);
  assert.equal(page.plays(), 0, "the person's own");
});

test("a second popup is answered once more", t => {
  const page = youtube(t);
  for (const expected of [1, 2]) {
    page.warn();
    page.pause();
    page.tick(3000);
    assert.equal(page.plays(), expected);
    page.document.querySelector("ytd-enforcement-message-view-model").remove();
    page.tick(1000);
  }
});

// Players made as web components: the video sits inside a shadow root.
function sealedPage(t, { mode = "open", videoSpeed = true } = {}) {
  let started = null;
  const heard = [];
  let roots = null;
  const page = run(t, `${SEALED}
    onVideo("loadedmetadata", video => ipcRenderer.heard("loadedmetadata", video));
    onVideo("play", video => ipcRenderer.heard("play", video));
    ipcRenderer.kept(videoRoots);`, {
    url: URL_A, body: "<film-player></film-player>", config: { resumeVideos: true, videoSpeed },
    ipcRenderer: { on: (name, run) => { if (name === "fox:media:started") started = run; }, heard: (name, video) => heard.push([name, video.id]), kept: set => { roots = set; } }
  });
  const host = page.document.querySelector("film-player");
  const root = host.attachShadow({ mode });
  const add = (id, { playing = true } = {}) => {
    const video = page.document.createElement("video");
    video.id = id;
    Object.defineProperties(video, { readyState: { value: 4 }, paused: { value: !playing } });
    root.append(video);
    return video;
  };
  return { ...page, host, root, heard, add, started: () => started(), kept: () => roots.size };
}

test("a video inside a shadow root is found when something starts playing, and heard once from then on", t => {
  const page = sealedPage(t);
  const film = page.add("film");
  assert.deepEqual(page.heard, []);
  page.started();
  assert.deepEqual(page.heard, [["loadedmetadata", "film"], ["play", "film"]], "it is told what it missed");
  page.tick(1500);
  page.started();
  page.tick(1500);
  film.dispatchEvent(new page.window.Event("play"));
  assert.equal(page.heard.length, 3, "one listener, however often the page was searched");
});

test("a player that puts its video in the page just after it started is found a second later", t => {
  const page = sealedPage(t);
  page.started();
  page.add("film");
  assert.deepEqual(page.heard, []);
  page.tick(1100);
  assert.deepEqual(page.heard, [["loadedmetadata", "film"], ["play", "film"]]);
});

test("a video of the page itself shown through a slot is heard once", t => {
  const page = sealedPage(t);
  page.add("trailer", { playing: false });
  page.root.append(page.document.createElement("slot"));
  const film = page.document.createElement("video");
  film.id = "film";
  page.host.append(film);
  page.started();
  page.heard.length = 0;
  film.dispatchEvent(new page.window.Event("play"));
  assert.deepEqual(page.heard, [["play", "film"]]);
});

test("a player taken out of the page is let go at the next search", t => {
  const page = sealedPage(t);
  page.add("film");
  page.started();
  assert.equal(page.kept(), 1);
  page.host.remove();
  page.tick(1100);
  assert.equal(page.kept(), 0);
});

test("with the speed keys off no player is held on to", t => {
  const page = sealedPage(t, { videoSpeed: false });
  page.add("film");
  page.started();
  assert.equal(page.heard.length, 2);
  assert.equal(page.kept(), 0);
});

test("a closed shadow root is left alone", t => {
  const page = sealedPage(t, { mode: "closed" });
  page.add("film");
  page.started();
  page.tick(1100);
  assert.deepEqual(page.heard, []);
});
