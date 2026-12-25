import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWatchProgress, finishedFrom, progressKey, WATCH_MAX_ENTRIES, WATCH_EXPIRY_MS } from "../watch-progress.mjs";

const URL_A = "https://films.example/watch?ep=1";
const base = { url: URL_A, title: "Episode 1", duration: 2700 };
const withDir = run => {
  const dir = mkdtempSync(join(tmpdir(), "squelch-watch-"));
  try { return run(dir, join(dir, "watch-progress.json")); } finally { rmSync(dir, { recursive: true, force: true }); }
};

test("the key is the page address without the hash, query kept; only web pages", () => {
  assert.equal(progressKey("https://films.example/watch?ep=1#t=5"), "https://films.example/watch?ep=1");
  assert.equal(progressKey("file:///C:/film.html"), null);
  assert.equal(progressKey("not a url"), null);
  assert.equal(progressKey(""), null);
});

test("saves a position and gives it back", () => {
  const store = createWatchProgress({ filePath: null });
  assert.equal(store.record({ ...base, position: 600 }), "saved");
  assert.equal(store.get("https://films.example/watch?ep=1#other").position, 600);
  assert.equal(store.get("https://films.example/watch?ep=2"), null);
  assert.equal(store.get(URL_A).title, "Episode 1");
});

test("short videos, early positions and bad numbers are ignored", () => {
  const store = createWatchProgress({ filePath: null });
  assert.equal(store.record({ ...base, duration: 599, position: 300 }), "ignored", "under 10 minutes");
  assert.equal(store.record({ ...base, duration: 600, position: 300 }), "saved", "exactly 10 minutes counts");
  store.clear();
  assert.equal(store.record({ ...base, position: 29 }), "ignored", "under 30 seconds in");
  assert.equal(store.record({ ...base, position: 30 }), "saved");
  assert.equal(store.record({ ...base, position: Number.NaN }), "ignored");
  assert.equal(store.record({ ...base, duration: Infinity, position: 100 }), "ignored", "a live stream has no end");
  assert.equal(store.record({ ...base, url: "file:///C:/x.mp4", position: 100 }), "ignored");
  assert.equal(store.list().length, 1);
});

test("the last two minutes or 5% count as finished and delete the entry", () => {
  const store = createWatchProgress({ filePath: null });
  store.record({ ...base, position: 1000 });
  assert.equal(store.record({ ...base, position: 2700 - 136 }), "saved");
  assert.equal(store.record({ ...base, position: 2700 - 135 }), "removed");
  assert.equal(store.get(URL_A), null);
  assert.equal(store.record({ ...base, position: 2700 - 60 }), "ignored", "nothing left to remove");
});

test("where the credits start: 2 minutes for short videos, 5% for films, never over 10 minutes", () => {
  assert.equal(finishedFrom(600), 480, "a 10-minute video: 2 minutes, not 30 seconds");
  assert.equal(finishedFrom(7200), 7200 - 360, "a 2-hour film: 6 minutes");
  assert.equal(finishedFrom(36_000), 36_000 - 600, "a 10-hour video: 10 minutes, not 30");
  const store = createWatchProgress({ filePath: null });
  store.record({ ...base, duration: 7200, position: 5000 });
  assert.equal(store.record({ ...base, duration: 7200, position: 6900 }), "removed", "stopped at the credits");
});

test("an earlier place replaces a later one only when the person settled on it", () => {
  const store = createWatchProgress({ filePath: null });
  store.record({ ...base, position: 1500 });
  assert.equal(store.record({ ...base, position: 40 }), "kept");
  assert.equal(store.get(URL_A).position, 1500);
  assert.equal(store.record({ ...base, position: 1497 }), "saved", "a seek that lands just before is not going back");
  assert.equal(store.record({ ...base, position: 1600 }), "saved", "further on needs no settling");
  assert.equal(store.record({ ...base, position: 300, settled: true }), "saved");
  assert.equal(store.get(URL_A).position, 300);
  assert.equal(store.record({ ...base, duration: 3600, position: 40 }), "saved", "a different video at the same address");
  assert.equal(store.record({ ...base, duration: 2700, position: 0, startOver: true }), "ignored", "starting over one video leaves another's place");
  assert.equal(store.record({ ...base, duration: 3600, position: 0, startOver: true }), "removed");
  assert.equal(store.get(URL_A), null);
});

test("a place saved by an older version inside the credits is dropped on load", () => withDir((_dir, filePath) => {
  writeFileSync(filePath, JSON.stringify({ entries: [{ url: URL_A, title: "Credits", position: 6900, duration: 7200, updatedAt: Date.now() }] }));
  assert.deepEqual(createWatchProgress({ filePath }).list(), []);
}));

test("YouTube is skipped, it remembers itself", () => {
  const store = createWatchProgress({ filePath: null });
  for (const url of ["https://www.youtube.com/watch?v=x", "https://youtu.be/x", "https://m.youtube.com/watch?v=x"]) {
    assert.equal(store.record({ ...base, url, position: 900 }), "ignored", url);
  }
  assert.equal(store.record({ ...base, url: "https://notyoutube.com/a", position: 900 }), "saved");
});

test("entries expire after 60 days", () => {
  let clock = 1_000_000;
  const store = createWatchProgress({ filePath: null, now: () => clock });
  store.record({ ...base, position: 900 });
  clock += WATCH_EXPIRY_MS - 1;
  assert.ok(store.get(URL_A));
  clock += 2;
  assert.equal(store.get(URL_A), null);
  assert.deepEqual(store.recent(6), []);
});

test("at most 200 entries; the oldest go first", () => {
  let clock = 1000;
  const store = createWatchProgress({ filePath: null, now: () => clock++ });
  for (let i = 0; i < WATCH_MAX_ENTRIES + 5; i++) store.record({ ...base, url: `https://s.example/${i}`, position: 900 });
  assert.equal(store.list().length, WATCH_MAX_ENTRIES);
  assert.equal(store.get("https://s.example/0"), null);
  assert.ok(store.get(`https://s.example/${WATCH_MAX_ENTRIES + 4}`));
});

test("recent gives the newest first, limited; remove and clear work; revision moves on every change", () => {
  let clock = 1000;
  const store = createWatchProgress({ filePath: null, now: () => clock++ });
  const r0 = store.revision();
  for (let i = 0; i < 8; i++) store.record({ ...base, url: `https://s.example/${i}`, title: `T${i}`, position: 900 });
  assert.ok(store.revision() > r0);
  assert.deepEqual(store.recent(3).map(item => item.title), ["T7", "T6", "T5"]);
  store.record({ ...base, url: "https://s.example/0", title: "T0", position: 1200 });
  assert.equal(store.recent(1)[0].title, "T0", "watching again moves it to the front");
  const r1 = store.revision();
  assert.equal(store.remove("https://s.example/0#x"), true);
  assert.equal(store.remove("https://s.example/0"), false);
  assert.ok(store.revision() > r1);
  const r2 = store.revision();
  store.clear();
  assert.ok(store.revision() > r2);
  assert.deepEqual(store.recent(6), []);
});

test("writes are coalesced, flushed on demand, and survive a restart", () => withDir((_dir, filePath) => {
  const timers = [];
  const store = createWatchProgress({ filePath, setTimer: fn => { timers.push(fn); return timers.length; }, clearTimer: () => {} });
  store.record({ ...base, position: 900 });
  store.record({ ...base, position: 910 });
  store.record({ ...base, position: 920 });
  assert.equal(timers.length, 1, "one pending write, not three");
  assert.equal(existsSync(filePath), false, "nothing on disk yet");
  store.flush();
  assert.equal(JSON.parse(readFileSync(filePath, "utf8")).entries.length, 1);
  const again = createWatchProgress({ filePath });
  assert.equal(again.get(URL_A).position, 920);
  again.remove(URL_A);
  again.flush();
  assert.equal(createWatchProgress({ filePath }).get(URL_A), null);
  // Nothing changed since: a flush does not touch the disk again.
  const before = readFileSync(filePath, "utf8");
  again.flush();
  assert.equal(readFileSync(filePath, "utf8"), before);
}));

test("a corrupt or odd file starts empty instead of failing", () => withDir((_dir, filePath) => {
  writeFileSync(filePath, "{ not json");
  assert.deepEqual(createWatchProgress({ filePath }).list(), []);
  writeFileSync(filePath, JSON.stringify({ entries: [null, 5, { url: "javascript:1", position: 100, duration: 900, updatedAt: Date.now() },
    { url: URL_A, position: "x", duration: 900, updatedAt: Date.now() }, { url: URL_A, title: "ok", position: 100, duration: 900, updatedAt: Date.now() }] }));
  const store = createWatchProgress({ filePath });
  assert.equal(store.list().length, 1);
  assert.equal(store.get(URL_A).title, "ok");
  store.record({ ...base, position: 900 });
  store.flush();
  assert.equal(createWatchProgress({ filePath }).get(URL_A).position, 900, "a corrupt file is replaced by the next write");
}));

test("a title is cut to a sensible length and never needs to be present", () => {
  const store = createWatchProgress({ filePath: null });
  store.record({ ...base, title: "x".repeat(500), position: 900 });
  assert.equal(store.get(URL_A).title.length, 160);
  store.record({ ...base, title: undefined, position: 900 });
  assert.equal(store.get(URL_A).title, "");
});
