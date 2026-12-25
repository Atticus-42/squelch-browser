import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as nodeFs from "node:fs";
import { createHistoryStore } from "../history-store.mjs";

async function tempFile(t) {
  const dir = await mkdtemp(join(tmpdir(), "fox-history-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "history.json");
}

function store(filePath, clock = { now: 1_000_000_000 }) {
  return createHistoryStore({ filePath, now: () => clock.now, setTimer: () => 1, clearTimer() {} });
}

test("records only web pages and suggests matches ranked by visits and recency", async t => {
  const filePath = await tempFile(t);
  const clock = { now: 10 * 86_400_000 };
  const history = store(filePath, clock);
  assert.equal(history.record("javascript:alert(1)"), false);
  assert.equal(history.record("file:///c:/secret.txt"), false);
  history.record("https://github.com/", "GitHub");
  history.record("https://github.com/", "GitHub");
  history.record("https://docs.github.com/en", "GitHub Docs");
  history.record("https://example.com/git-guide", "A git guide");
  history.record("https://duckduckgo.com/?q=git", "git at DuckDuckGo");

  assert.deepEqual(history.suggest("git").map(item => item.url), [
    "https://github.com/", "https://docs.github.com/en", "https://example.com/git-guide"
  ]);
  assert.deepEqual(history.suggest("github docs").map(item => item.title), ["GitHub Docs"]);
  assert.deepEqual(history.suggest("   "), []);
  assert.equal(history.suggest("git", 1).length, 1);
});

test("persists, reloads, updates titles, and clears history", async t => {
  const filePath = await tempFile(t);
  const history = store(filePath);
  history.record("https://fox.example/", "");
  history.setTitle("https://fox.example/", "Squelch Example");
  assert.equal(history.flush(), true);
  const saved = JSON.parse(await readFile(filePath, "utf8"));
  assert.equal(saved.entries[0].title, "Squelch Example");

  const reloaded = store(filePath);
  assert.deepEqual(reloaded.suggest("fox"), [{ url: "https://fox.example/", title: "Squelch Example" }]);
  reloaded.clear();
  assert.equal(reloaded.size(), 0);
  assert.deepEqual(JSON.parse(await readFile(filePath, "utf8")).entries, []);
});

test("merges history imported from another browser", async t => {
  const history = store(await tempFile(t));
  history.record("https://github.com/", "GitHub");
  const added = history.importEntries([
    { url: "https://github.com/", title: "Old title", visits: 4, lastVisit: 5 },
    { url: "https://news.example/", title: "News", visits: 2, lastVisit: 7 },
    { url: "javascript:alert(1)", visits: 1, lastVisit: 1 }
  ]);
  assert.equal(added, 1);
  assert.equal(history.size(), 2);
  assert.equal(history.suggest("github")[0].title, "GitHub");
  assert.equal(history.suggest("news")[0].url, "https://news.example/");
});

test("lists visits by time, deletes a time range, and forgets whole sites", async t => {
  const clock = { now: 1_000_000 };
  const history = store(await tempFile(t), clock);
  history.record("https://news.example/", "News");
  clock.now = 2_000_000;
  history.record("https://mail.example/inbox", "Inbox");
  clock.now = 3_000_000;
  history.record("https://news.example/", "News");
  history.record("https://docs.sub.news.example/a", "Docs");

  const all = history.timeline();
  assert.deepEqual(all.visits.map(visit => [visit.title, visit.time]), [["News", 3_000_000], ["Docs", 3_000_000], ["Inbox", 2_000_000], ["News", 1_000_000]]);
  assert.equal(all.more, false);
  const page = history.timeline({ limit: 2 });
  assert.equal(page.more, true);
  assert.deepEqual(history.timeline({ before: 2_000_000 }).visits.map(visit => visit.time), [1_000_000]);
  assert.deepEqual(history.timeline({ query: "inbox" }).visits.map(visit => visit.url), ["https://mail.example/inbox"]);

  assert.equal(history.removeRange(2_500_000), 2);
  assert.deepEqual(history.timeline().visits.map(visit => visit.title), ["Inbox", "News"]);
  assert.equal(history.suggest("news")[0].url, "https://news.example/");

  history.record("https://docs.sub.news.example/b", "More docs");
  assert.equal(history.forgetSite("news.example"), 2);
  assert.deepEqual(history.timeline().visits.map(visit => visit.title), ["Inbox"]);
  assert.equal(history.removeUrls(["https://mail.example/inbox"]), 1);
  assert.equal(history.size(), 0);
});

test("sync merges are idempotent: the same entry twice doesn't add visits", async t => {
  const history = store(await tempFile(t));
  history.record("https://github.com/", "GitHub");
  const [mine] = history.exportEntries();
  const merged = { url: "https://github.com/", title: "GitHub", visits: 3, lastVisit: mine.lastVisit + 5, times: [...mine.times, mine.lastVisit + 5] };
  assert.equal(history.mergeEntries([merged, { url: "javascript:alert(1)" }]), 1);
  assert.equal(history.mergeEntries([merged]), 1);
  const [after] = history.exportEntries();
  assert.equal(after.visits, 3);
  assert.deepEqual(after.times, merged.times);
  assert.equal(history.has("https://github.com/"), true);
  assert.equal(history.has("https://nope.example/"), false);
});

test("a failed save keeps the history dirty, logs once, and the next flush retries", async t => {
  const filePath = await tempFile(t);
  const logs = [];
  // A directory sitting where the file should go makes the final rename fail with a non-retryable error.
  await mkdir(filePath);
  const history = createHistoryStore({ filePath, now: () => 1, setTimer: () => 1, clearTimer() {}, log: message => logs.push(message) });
  history.record("https://example.com/", "Example");
  assert.equal(history.flush(), false);
  assert.equal(history.flush(), false, "still dirty after the failure");
  assert.equal(logs.length, 1, "logged once, not on every retry");
  await rm(filePath, { recursive: true });
  assert.equal(history.flush(), true);
  assert.equal(JSON.parse(await readFile(filePath, "utf8")).entries[0].url, "https://example.com/");
  assert.equal(history.flush(), false, "clean after a successful write");
  assert.deepEqual((await readdir(join(filePath, ".."))), ["history.json"], "no temp files left");
});

test("revision moves only when the saved history really changes", async t => {
  const history = store(await tempFile(t));
  const start = history.revision();
  assert.equal(history.record("javascript:alert(1)"), false);
  assert.equal(history.revision(), start);
  history.record("https://example.com/", "Example");
  const afterRecord = history.revision();
  assert.notEqual(afterRecord, start);
  assert.equal(history.setTitle("https://example.com/", "Example"), false);
  assert.equal(history.revision(), afterRecord);
  history.setTitle("https://example.com/", "Renamed");
  assert.notEqual(history.revision(), afterRecord);
  const beforeClear = history.revision();
  history.clear();
  assert.notEqual(history.revision(), beforeClear);
});

// A store whose timer is run by hand and whose asynchronous file writes can be held back.
async function held(t) {
  const filePath = await tempFile(t);
  const timers = [];
  const gates = [];
  const counts = { writes: 0, renames: 0 };
  const fs = {
    ...nodeFs,
    renameSync: (from, to) => { counts.renames++; nodeFs.renameSync(from, to); },
    promises: {
      ...nodeFs.promises,
      writeFile: async (...args) => {
        counts.writes++;
        await new Promise(resolve => gates.push(resolve));
        return nodeFs.promises.writeFile(...args);
      }
    }
  };
  const history = createHistoryStore({ filePath, fs, setTimer: callback => { timers.push(callback); return timers.length; }, clearTimer() {} });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const release = async () => { while (!gates.length) await tick(); gates.shift()(); };
  const saved = async () => JSON.parse(await readFile(filePath, "utf8")).entries.map(entry => entry.url);
  const files = () => readdir(join(filePath, ".."));
  return { history, timers, counts, release, saved, files, tick };
}

test("the debounced save writes off the main thread, one write at a time", async t => {
  const { history, timers, counts, release, saved, files, tick } = await held(t);
  history.record("https://one.example/");
  const first = timers.at(-1)();
  assert.equal(typeof first?.then, "function", "the timer's save does not block");
  while (!counts.writes) await tick();
  history.record("https://two.example/");
  const second = timers.at(-1)();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(counts.writes, 1, "the second save waits for the first");
  await release();
  await first;
  await second;
  // The first write started another for the change made meanwhile. Await it instead of reading the
  // file in a loop, which would hold it open and make Windows refuse the replace.
  const third = timers.at(-1)();
  await release();
  await third;
  assert.deepEqual(await saved(), ["https://one.example/", "https://two.example/"]);
  assert.deepEqual(await files(), ["history.json"]);
});

test("flush during a slow write saves everything and the older write never replaces it", async t => {
  const { history, timers, release, saved, files } = await held(t);
  history.record("https://one.example/");
  const writing = timers.at(-1)();
  history.record("https://two.example/");
  assert.equal(history.flush(), true);
  assert.deepEqual(await saved(), ["https://one.example/", "https://two.example/"]);
  await release();
  await writing;
  assert.deepEqual(await saved(), ["https://one.example/", "https://two.example/"]);
  assert.deepEqual(await files(), ["history.json"], "no temp files left");
  assert.equal(history.flush(), false);
});

test("a failed background save stays dirty and the next flush retries", async t => {
  const filePath = await tempFile(t);
  await mkdir(filePath);
  const logs = [];
  let fire;
  const history = createHistoryStore({ filePath, setTimer: callback => { fire = callback; return 1; }, clearTimer() {}, log: message => logs.push(message) });
  history.record("https://example.com/");
  await fire();
  assert.equal(logs.length, 1);
  await rm(filePath, { recursive: true });
  assert.equal(history.flush(), true);
});

test("the recent list is kept until history changes", async t => {
  const clock = { now: 10 * 86_400_000, reads: 0 };
  const history = createHistoryStore({ filePath: await tempFile(t), now: () => { clock.reads++; return clock.now; }, setTimer: () => 1, clearTimer() {} });
  history.record("https://one.example/", "One");
  const first = history.recent(5);
  const reads = clock.reads;
  assert.deepEqual(history.recent(5), first);
  assert.equal(clock.reads, reads, "not ranked again");
  history.setTitle("https://one.example/", "Renamed");
  assert.equal(history.recent(5)[0].title, "Renamed");
  history.record("https://two.example/", "Two");
  assert.equal(history.recent(5).length, 2);
  history.removeUrls(["https://two.example/"]);
  assert.equal(history.recent(5).length, 1);
});
