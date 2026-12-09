import test from "node:test";
import assert from "node:assert/strict";
import { createEscapeTap, DOUBLE_ESCAPE_MS, silenceMessage, silencedTabs, tabsToMute, takeVisited } from "../silence.mjs";

const esc = (extra = {}) => ({ type: "keyDown", key: "Escape", ...extra });

test("two Escapes within 400 ms make a double; the window is inclusive and a slower pair is not", () => {
  assert.equal(DOUBLE_ESCAPE_MS, 400);
  const tap = createEscapeTap();
  assert.equal(tap.press(esc(), { now: 1000 }), false);
  assert.equal(tap.press(esc(), { now: 1399 }), true);
  assert.equal(tap.press(esc(), { now: 2000 }), false);
  assert.equal(tap.press(esc(), { now: 2400 }), true, "exactly 400 ms still counts");
  assert.equal(tap.press(esc(), { now: 3000 }), false);
  assert.equal(tap.press(esc(), { now: 3401 }), false, "401 ms is too slow");
});

test("a double fires once: the next Escape starts a new pair", () => {
  const tap = createEscapeTap();
  assert.equal(tap.press(esc(), { now: 0 }), false);
  assert.equal(tap.press(esc(), { now: 100 }), true);
  assert.equal(tap.press(esc(), { now: 200 }), false);
  assert.equal(tap.press(esc(), { now: 300 }), true);
});

test("single-Escape behaviours stay single: a consumed Esc is never half of a double", () => {
  const tap = createEscapeTap();
  // Esc that stopped a load or left fullscreen was consumed by that behaviour.
  assert.equal(tap.press(esc(), { now: 0, consumed: true }), false);
  assert.equal(tap.press(esc(), { now: 100 }), false, "the press after a consumed one only arms");
  assert.equal(tap.press(esc(), { now: 150 }), true);
  // A consumed Esc between two plain ones breaks the pair as well.
  const again = createEscapeTap();
  again.press(esc(), { now: 0 });
  again.press(esc(), { now: 50, consumed: true });
  assert.equal(again.press(esc(), { now: 80 }), false);
});

test("other keys, modifiers, key repeat and key-up events do not count", () => {
  const tap = createEscapeTap();
  tap.press(esc(), { now: 0 });
  assert.equal(tap.press({ type: "keyDown", key: "a" }, { now: 50 }), false);
  assert.equal(tap.press(esc(), { now: 100 }), false, "a different key in between starts over");
  const held = createEscapeTap();
  held.press(esc(), { now: 0 });
  assert.equal(held.press(esc({ isAutoRepeat: true }), { now: 30 }), false, "holding Esc is not a double press");
  assert.equal(held.press(esc({ isAutoRepeat: true }), { now: 60 }), false);
  const keyUp = createEscapeTap();
  keyUp.press(esc(), { now: 0 });
  assert.equal(keyUp.press({ type: "keyUp", key: "Escape" }, { now: 50 }), false);
  assert.equal(keyUp.press(esc(), { now: 100 }), true, "key-up events are ignored, not resetting");
  for (const modifier of ["control", "alt", "meta", "shift"]) {
    const other = createEscapeTap();
    other.press(esc(), { now: 0 });
    assert.equal(other.press(esc({ [modifier]: true }), { now: 50 }), false, `${modifier}+Esc`);
  }
});

test("reset forgets a pending first press", () => {
  const tap = createEscapeTap();
  tap.press(esc(), { now: 0 });
  tap.reset();
  assert.equal(tap.press(esc(), { now: 10 }), false);
});

test("only tabs that are making sound and not already muted get muted", () => {
  const tabs = [
    { id: "a", audible: true, muted: false },
    { id: "b", audible: true, muted: true },
    { id: "c", audible: false, muted: false },
    { id: "d", audible: false, muted: true }
  ];
  assert.deepEqual(tabsToMute(tabs), ["a"]);
  assert.deepEqual(tabsToMute([]), []);
});

test("a tab counts as silenced when media was paused in it or it was muted", () => {
  const results = [
    { id: "a", paused: 2, muted: true },
    { id: "b", paused: 0, muted: false },
    { id: "c", paused: 1, muted: false },
    { id: "d", paused: 0, muted: true }
  ];
  assert.deepEqual(silencedTabs(results).map(item => item.id), ["a", "c", "d"]);
  assert.equal(silenceMessage(1), "Silenced 1 tab");
  assert.equal(silenceMessage(3), "Silenced 3 tabs");
});

test("silenced tabs are unmuted when visited, but the tab on screen only after you leave and return", () => {
  const entries = new Map([["on-screen", { away: false }], ["other", { away: true }]]);
  assert.deepEqual(takeVisited(entries, "on-screen"), [], "still on the tab it was silenced on");
  assert.deepEqual(takeVisited(entries, "other"), ["other"], "visiting another silenced tab unmutes it");
  assert.equal(entries.has("other"), false);
  assert.equal(entries.get("on-screen").away, true, "leaving it arms it");
  assert.deepEqual(takeVisited(entries, "on-screen"), ["on-screen"]);
  assert.equal(entries.size, 0);
});

test("closed tabs drop out of the bookkeeping", () => {
  const entries = new Map([["gone", { away: true }], ["here", { away: true }]]);
  assert.deepEqual(takeVisited(entries, "elsewhere", new Set(["here", "elsewhere"])), []);
  assert.deepEqual([...entries.keys()], ["here"]);
});
