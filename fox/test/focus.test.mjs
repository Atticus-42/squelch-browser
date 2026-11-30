import test from "node:test";
import assert from "node:assert/strict";
import { focusSite, focusPreferences, createFocusTimer, MINUTE } from "../focus.mjs";

test("Focus matches registrable sites, including public and private suffixes", () => {
  assert.equal(focusSite("https://M.YouTube.com./watch?v=1"), "youtube.com");
  assert.equal(focusSite("https://a.news.co.uk/x"), "news.co.uk");
  assert.equal(focusSite("https://youtube.com.evil.test"), "evil.test");
  assert.equal(focusSite("https://bücher.de"), "xn--bcher-kva.de");
  for (const url of ["file:///youtube.com", "javascript:alert(1)", "https://com", "https://co.uk", "bad domain"]) assert.equal(focusSite(url), "");
  assert.equal(focusSite("http://127.0.0.1:1234"), "127.0.0.1");
  assert.deepEqual(focusPreferences({ sites: ["www.youtube.com", "https://youtube.com/a", "x.com", "bad domain"] }).sites, ["youtube.com", "x.com"]);
  assert.equal(focusPreferences({ sites: [] }).sites.length, 0);
  assert.equal(focusPreferences().sites.length, 9);
});

test("Focus clock rounds up, persists, counts holds, and grants only one allowance", () => {
  let time = new Date(2026, 10, 23, 10).getTime();
  let saved;
  const timer = createFocusTimer({ now: () => time, persist: value => { saved = value; } });
  assert.equal(timer.start(26), false);
  assert.equal(timer.start(25), true);
  assert.equal(timer.start(50), false);
  assert.equal(timer.view().minutesLeft, 25);
  time += MINUTE + 1;
  assert.equal(timer.view().minutesLeft, 24);
  assert.equal(timer.hold("https://m.youtube.com", ["youtube.com"]), "youtube.com");
  assert.equal(timer.hold("https://youtube.com.evil.test", ["youtube.com"]), "");
  assert.equal(timer.allow("youtube.com"), true);
  assert.equal(timer.allow("youtube.com"), false);
  assert.equal(timer.hold("https://www.youtube.com", ["youtube.com"]), "");
  const restored = createFocusTimer({ saved, now: () => time });
  assert.equal(restored.view().minutesLeft, 24);
  time += 5 * MINUTE;
  assert.equal(restored.hold("https://youtube.com", ["youtube.com"]), "youtube.com");
  assert.equal(restored.allow("youtube.com"), false);
  assert.equal(restored.view().held, 2);
});

test("Focus completion happens once across restart and break time adds no totals", () => {
  let time = new Date(2026, 10, 23, 10).getTime();
  let saved;
  const completed = [];
  const options = { now: () => time, persist: value => { saved = value; }, onComplete: value => completed.push(value) };
  const timer = createFocusTimer(options);
  timer.start(50);
  time += 50 * MINUTE;
  const restored = createFocusTimer({ ...options, saved });
  restored.tick(); restored.tick();
  assert.equal(completed.length, 1);
  assert.equal(restored.view().running, false);
  assert.equal(restored.view().sessionsCompleted, 1);
  assert.equal(restored.view().minutesThisWeek, 50);
  const again = createFocusTimer({ ...options, saved });
  again.tick();
  assert.equal(completed.length, 1);
  assert.equal(again.start(5, "break"), true);
  assert.equal(again.hold("https://x.com", ["x.com"]), "");
  time += 5 * MINUTE;
  again.tick();
  assert.equal(again.view().sessionsCompleted, 1);
  assert.equal(again.view().minutesThisWeek, 50);
  assert.equal(again.start(90), true);
  time += 10 * MINUTE;
  again.end();
  assert.equal(again.view().sessionsCompleted, 1);
  assert.equal(again.view().minutesThisWeek, 50);
});

test("Weekly focus minutes split at local Monday and old weeks expire", () => {
  let time = new Date(2026, 10, 22, 23, 50).getTime();
  const timer = createFocusTimer({ now: () => time });
  timer.start(25);
  time += 25 * MINUTE;
  timer.tick();
  assert.equal(timer.view().minutesThisWeek, 15);
  time += 7 * 24 * 60 * MINUTE;
  assert.equal(timer.view().minutesThisWeek, 0);
});

test("Malformed saved sessions and numeric fields cannot poison Focus state", () => {
  const timer = createFocusTimer({ saved: { session: { minutes: -1, endAt: Infinity }, sessionsCompleted: -4, weeks: { bad: Infinity } } });
  assert.equal(timer.view().running, false);
  assert.equal(timer.view().sessionsCompleted, 0);
  assert.equal(timer.view().minutesThisWeek, 0);
});
