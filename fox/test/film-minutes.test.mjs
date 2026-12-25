import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";

import { createFilmMinutes, MINUTES_EVERY_MS } from "../film-minutes.mjs";
import { appSource } from "./load-app.mjs";

function clock() {
  let time = 0, next = 1, hidden = false;
  const timers = new Map();
  const pushes = [];
  const read = new Map(); // what the window has, for the tabs it knows
  const tabs = new Map();
  const minutes = createFilmMinutes({
    push: () => { pushes.push(time); for (const [id, key] of tabs) read.set(id, minutes.minutesFor(id, key)); },
    hidden: () => hidden, now: () => time, setTimer: (run, ms) => { timers.set(next, { run, at: time + ms }); return next++; }, clearTimer: id => timers.delete(id)
  });
  const advance = ms => {
    const end = time + ms;
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      time = due[1].at;
      due[1].run();
    }
    time = end;
  };
  return { hide: value => { hidden = value; }, minutes, timers, pushes, read, tabs, advance, time: () => time };
}
// A film played for some time, reporting every 10 s as the page does.
function play(ctx, id, key, from, seconds, rate = 1) {
  for (let at = 0; at <= seconds; at += 10) {
    ctx.minutes.report(id, key, from - at * rate);
    if (at < seconds) ctx.advance(10_000);
  }
}
const gaps = pushes => pushes.slice(1).map((at, index) => at - pushes[index]);

test("a playing film shows its minutes and pushes no more than once a minute", () => {
  for (const rate of [1, 2, 3]) {
    const ctx = clock();
    ctx.tabs.set(1, "film");
    play(ctx, 1, "film", 3599, 600, rate);
    assert.ok(ctx.pushes.length >= 9 && ctx.pushes.length <= 11, String(ctx.pushes.length));
    assert.ok(gaps(ctx.pushes).every(gap => gap >= MINUTES_EVERY_MS), gaps(ctx.pushes).join());
    assert.ok(ctx.read.get(1) - Math.floor((3599 - 600 * rate) / 60) <= rate, "no more than a minute behind");
  }
});

test("two films together, and starting and pausing over and over, keep to the same limit", () => {
  const ctx = clock();
  ctx.tabs.set(1, "one").set(2, "two");
  for (let at = 0; at < 600; at += 5) {
    ctx.minutes.report(1, "one", at % 10 ? null : 3000 - at);
    ctx.minutes.report(2, "two", 5015 - at);
    ctx.advance(5000);
  }
  assert.ok(gaps(ctx.pushes).every(gap => gap >= MINUTES_EVERY_MS), gaps(ctx.pushes).join());
});

test("pausing clears the minutes, and then nothing runs", () => {
  const ctx = clock();
  ctx.tabs.set(1, "film");
  play(ctx, 1, "film", 1630, 0);
  assert.equal(ctx.read.get(1), 27);
  ctx.minutes.report(1, "film", null);
  assert.equal(ctx.minutes.minutesFor(1, "film"), null, "any other push already carries it");
  ctx.advance(3_600_000);
  assert.equal(ctx.pushes.length, 1, "so none of its own is needed");
  assert.equal(ctx.timers.size, 0);
});

test("without a playing film nothing is pushed and no timer exists", () => {
  const ctx = clock();
  ctx.minutes.report(1, "film", null);
  ctx.minutes.report(1, null, 500);
  ctx.minutes.report(1, "film", NaN);
  assert.equal(ctx.minutes.minutesFor(1, "film"), null);
  ctx.advance(3_600_000);
  assert.deepEqual([ctx.pushes.length, ctx.timers.size], [0, 0]);
});

test("a player that goes quiet, or a tab that closes, is dropped once and leaves nothing running", () => {
  for (const known of [true, false]) {
    const ctx = clock();
    if (known) ctx.tabs.set(1, "film");
    play(ctx, 1, "film", 1630, 0);
    ctx.advance(3_600_000);
    assert.equal(ctx.pushes.length, 2);
    assert.equal(ctx.timers.size, 0);
    if (known) assert.equal(ctx.read.get(1), null);
  }
});

test("a tab that went to another page no longer shows the film's minutes", () => {
  const ctx = clock();
  play(ctx, 1, "film", 1630, 0);
  assert.equal(ctx.minutes.minutesFor(1, "elsewhere"), null);
  ctx.advance(3_600_000);
  assert.equal(ctx.pushes.length, 1);
  assert.equal(ctx.timers.size, 0);
});

test("hiding viewing details gives nothing out, and showing them again is right at once", () => {
  const ctx = clock();
  ctx.tabs.set(1, "film");
  play(ctx, 1, "film", 1630, 20);
  const before = ctx.pushes.length;
  ctx.hide(true);
  assert.equal(ctx.minutes.minutesFor(1, "film"), null);
  play(ctx, 1, "film", 1600, 300);
  assert.equal(ctx.pushes.length, before);
  ctx.hide(false);
  assert.equal(ctx.minutes.minutesFor(1, "film"), 21);
  ctx.hide(true);
  ctx.minutes.minutesFor(1, "film");
  ctx.advance(3_600_000);
  assert.deepEqual([ctx.pushes.length, ctx.timers.size], [before, 0]);
});

test("the tab strip changes only the minutes' text, and says them in the tab's name", async t => {
  const dom = new JSDOM(await readFile(new URL("../ui/index.html", import.meta.url), "utf8"), { runScripts: "dangerously" });
  const { window } = dom;
  t.after(() => window.close());
  let push;
  const tab = { id: "a", title: "Nine Floors Down", url: "https://films.example/nine", audible: true };
  window.foxBrowser = {
    getState: async () => ({ tabs: [{ ...tab, minutesLeft: 27 }, { id: "b", title: "Other", url: "https://b.example/" }], activeTabId: "b", bookmarks: [], ui: {}, shortcuts: {} }),
    onState: callback => { push = callback; }, onFocusAddress() {}, onCommand() {}, setOverlay() {}, setChrome() {}
  };
  await window.eval(`(async () => { ${await appSource(window)} })()`);
  await new Promise(resolve => setTimeout(resolve, 0));
  const item = window.document.querySelector(".tab");
  const minutes = () => item.querySelector(".minutes")?.textContent ?? null;
  const send = (minutesLeft, ui = {}) => push({ tabs: [{ ...tab, minutesLeft }, { id: "b", title: "Other", url: "https://b.example/" }], ui });
  assert.equal(minutes(), "27 min");
  assert.equal(item.getAttribute("aria-label"), "Nine Floors Down (playing sound), 27 min left");
  assert.equal(window.document.querySelectorAll(".minutes").length, 1);
  send(26);
  assert.ok(item.isConnected, "the tab was not built again");
  assert.equal(minutes(), "26 min");
  send(0);
  assert.equal(minutes(), "<1 min");
  send(75);
  assert.equal(minutes(), "1 h 15 min");
  send(null);
  assert.equal(minutes(), null);
  assert.equal(item.getAttribute("aria-label"), "Nine Floors Down (playing sound)");
  send(26, { hideViewing: true });
  assert.equal(minutes(), null);
});
