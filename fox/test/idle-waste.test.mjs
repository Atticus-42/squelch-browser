import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { createIdleCloser, createSwitchedInterval } from "../idle-timer.mjs";

const here = new URL("..", import.meta.url);
const source = name => readFileSync(new URL(name, here), "utf8");
const youtube = createRequire(import.meta.url)("../preload-youtube.cjs");

function fakeTimers() {
  const timers = new Map();
  let next = 1;
  return {
    timers,
    set: fn => { const id = { id: next++, fn, unref() {} }; timers.set(id.id, id); return id; },
    clear: id => timers.delete(id.id)
  };
}

test("idle closer closes once after the last touch and can be re-armed", () => {
  const fake = fakeTimers();
  let closed = 0;
  const idle = createIdleCloser({ ms: 15_000, close: () => { closed++; }, setTimer: fake.set, clearTimer: fake.clear });
  idle.touch();
  idle.touch();
  assert.equal(fake.timers.size, 1, "a new touch replaces the pending timer");
  [...fake.timers.values()][0].fn();
  assert.equal(closed, 1);
  assert.equal(idle.pending, false);
  fake.timers.clear();
  idle.touch();
  assert.equal(idle.pending, true);
  idle.cancel();
  assert.equal(fake.timers.size, 0);
});

test("switched interval runs only between start and stop", () => {
  const fake = fakeTimers();
  const loop = createSwitchedInterval(() => {}, 1000, { setTimer: fake.set, clearTimer: fake.clear });
  assert.equal(fake.timers.size, 0);
  loop.start();
  loop.start();
  assert.equal(fake.timers.size, 1);
  assert.equal(loop.running, true);
  loop.stop();
  loop.stop();
  assert.equal(fake.timers.size, 0);
  assert.equal(loop.running, false);
});

test("the YouTube tools only ask for config on YouTube hosts", () => {
  for (const host of ["youtube.com", "www.youtube.com", "m.youtube.com", "www.youtube-nocookie.com"]) assert.equal(youtube.isYouTubeHost(host), true, host);
  for (const host of ["example.com", "notyoutube.com", "youtube.com.evil.test", "", undefined]) assert.equal(youtube.isYouTubeHost(host), false, String(host));
  assert.match(source("preload-youtube.cjs"), /window === window\.top && isYouTubeHost\(location\.hostname\)/u);
});

test("page click reports are asynchronous, not synchronous IPC", () => {
  const preload = source("preload-page-tools.cjs");
  assert.doesNotMatch(preload, /sendSync\("fox:page-tools:click"/u);
  assert.match(preload, /ipcRenderer\.send\("fox:page-tools:click"/u);
  assert.doesNotMatch(source("features/popup-ui.mjs"), /fox:page-tools:click[\s\S]{0,80}returnValue/u);
});
