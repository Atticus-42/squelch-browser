import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSettingsStore } from "../settings-store.mjs";

test("persists Squelch settings across store instances", async t => {
const directory = await mkdtemp(join(tmpdir(), "fox-settings-"));
t.after(() => rm(directory, { recursive: true, force: true }));
const path = join(directory, "settings.json");
const store = createSettingsStore({ filePath: path });
const settings = { theme: "dark", ui: { verticalTabs: true } };
await store.save(settings);
assert.deepEqual(JSON.parse(await readFile(path, "utf8")), settings);
const reloaded = createSettingsStore({ filePath: path });
assert.deepEqual(await reloaded.load(), settings);
});

// What a valid, empty settings file looks like in this edition.
const base = {};

async function profile(t) {
  const directory = await mkdtemp(join(tmpdir(), "fox-settings-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, path: join(directory, "settings.json") };
}
const names = async directory => (await readdir(directory)).sort();

test("corrupt, truncated and empty settings files are set aside and Squelch starts with defaults", async t => {
  for (const content of ["this is not json", '{"theme": "dark", "bookmarks": [{"id"', "", "[]", "null"]) {
    const { directory, path } = await profile(t);
    await writeFile(path, content);
    const store = createSettingsStore({ filePath: path, now: () => Date.UTC(2026, 11, 9, 10, 15, 30) });
    assert.deepEqual(await store.load(), base, JSON.stringify(content));
    const notice = store.takeRecovery();
    assert.equal(notice.restoredFromBackup, false);
    assert.equal(notice.message, "Squelch reset damaged settings; your old file was kept as settings.json.corrupt-20261209T101530");
    assert.equal(await readFile(join(directory, "settings.json.corrupt-20261209T101530"), "utf8"), content);
    assert.equal(store.takeRecovery(), null, "reported only once");
    // The profile is usable again: a save writes a normal file.
    await store.save({ ...base, theme: "dark" });
    assert.equal(JSON.parse(await readFile(path, "utf8")).theme, "dark");
  }
});

test("a missing settings file starts with defaults and reports nothing", async t => {
  const { path } = await profile(t);
  const store = createSettingsStore({ filePath: path });
  assert.deepEqual(await store.load(), base);
  assert.equal(store.takeRecovery(), null);
});

test("a damaged settings file falls back to the last good backup and keeps the damaged copy", async t => {
  const { directory, path } = await profile(t);
  const store = createSettingsStore({ filePath: path, now: () => Date.UTC(2026, 11, 9, 10, 15, 30) });
  await store.save({ ...base, theme: "dark" });
  await store.save({ ...base, theme: "light" });
  await writeFile(path, '{"theme": "da');

  const reopened = createSettingsStore({ filePath: path, now: () => Date.UTC(2026, 11, 9, 10, 15, 30) });
  assert.equal((await reopened.load()).theme, "dark", "the backup is the save before the last one");
  const notice = reopened.takeRecovery();
  assert.equal(notice.restoredFromBackup, true);
  assert.match(notice.message, /^Squelch restored your settings from a backup; the damaged file was kept as settings.json.corrupt-/u);
  assert.equal(await readFile(join(directory, "settings.json.corrupt-20261209T101530"), "utf8"), '{"theme": "da');
  // The restored settings are the real file again, so the next launch needs no recovery.
  const third = createSettingsStore({ filePath: path });
  assert.equal((await third.load()).theme, "dark");
  assert.equal(third.takeRecovery(), null);
});

test("a damaged file never replaces the backup when the next save happens", async t => {
  const { path } = await profile(t);
  const store = createSettingsStore({ filePath: path });
  await store.save({ ...base, theme: "dark" });
  await store.save({ ...base, theme: "light" });
  await writeFile(path, "{broken");
  await store.save({ ...base, theme: "blue" });
  assert.equal(JSON.parse(await readFile(`${path}.bak`, "utf8")).theme, "dark");
});

test("a failed read is not remembered: the next load tries again", async t => {
  const { path } = await profile(t);
  // A directory in place of the file makes reading fail with EISDIR, which is not file damage.
  await mkdir(path);
  const store = createSettingsStore({ filePath: path });
  await assert.rejects(store.load(), { code: "EISDIR" });
  await assert.rejects(store.load(), { code: "EISDIR" });
  await rm(path, { recursive: true });
  await writeFile(path, JSON.stringify({ ...base, theme: "dark" }));
  assert.equal((await store.load()).theme, "dark", "the earlier failure was not cached");
  assert.equal(store.takeRecovery(), null);
});

test("concurrent first loads share one recovery", async t => {
  const { directory, path } = await profile(t);
  await writeFile(path, "{broken");
  const store = createSettingsStore({ filePath: path });
  const results = await Promise.all([store.load(), store.load(), store.load()]);
  assert.deepEqual(results, [base, base, base]);
  assert.equal((await names(directory)).filter(name => name.includes(".corrupt-")).length, 1);
});

test("only the three newest set-aside settings files are kept", async t => {
  const { directory, path } = await profile(t);
  for (let second = 1; second <= 5; second++) {
    await writeFile(path, "{broken " + second);
    await createSettingsStore({ filePath: path, now: () => Date.UTC(2026, 11, 9, 10, 0, second) }).load();
  }
  assert.deepEqual((await names(directory)).filter(name => name.includes(".corrupt-")), [
    "settings.json.corrupt-20261209T100003", "settings.json.corrupt-20261209T100004", "settings.json.corrupt-20261209T100005"
  ]);
});

test("settings writes stay atomic: no temporary files are left behind", async t => {
  const { directory, path } = await profile(t);
  const store = createSettingsStore({ filePath: path });
  await Promise.all([1, 2, 3, 4].map(n => store.save({ ...base, count: n })));
  assert.deepEqual((await names(directory)).filter(name => name.endsWith(".tmp")), []);
  assert.equal(JSON.parse(await readFile(path, "utf8")).count, 4);
});

// The atomic API: callers change only their own keys, inside the store's write queue, so two changes
// made at the same time can never undo each other (the old "load, spread, save" pattern could).
test("concurrent update() calls on different keys and on the same key lose nothing", async t => {
  const { path } = await profile(t);
  const store = createSettingsStore({ filePath: path });
  await store.load();
  await Promise.all([
    store.update("bookmarks", (prev = []) => [...prev, { id: "a" }]),
    store.update("mutedSites", (prev = []) => [...prev, "x.example"]),
    store.update("bookmarks", (prev = []) => [...prev, { id: "b" }]),
    store.patch({ theme: "dark" }),
    store.update("mutedSites", (prev = []) => [...prev, "y.example"]),
    ...Array.from({ length: 10 }, () => store.update("count", (prev = 0) => prev + 1))
  ]);
  const saved = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(saved.bookmarks, [{ id: "a" }, { id: "b" }]);
  assert.deepEqual(saved.mutedSites, ["x.example", "y.example"]);
  assert.equal(saved.theme, "dark");
  assert.equal(saved.count, 10);
  assert.deepEqual(await store.load(), { ...base, bookmarks: [{ id: "a" }, { id: "b" }], mutedSites: ["x.example", "y.example"], theme: "dark", count: 10 });
});

test("patch() merges only the keys it is given", async t => {
  const { path } = await profile(t);
  const store = createSettingsStore({ filePath: path });
  await store.save({ ...base, theme: "dark", ui: { a: true } });
  const result = await store.patch({ ui: { b: true } });
  assert.deepEqual(result, { ...base, theme: "dark", ui: { b: true } });
  assert.deepEqual(await createSettingsStore({ filePath: path }).load(), { ...base, theme: "dark", ui: { b: true } });
  await assert.rejects(store.patch(null), TypeError);
  await assert.rejects(store.patch([1]), TypeError);
  await assert.rejects(store.update("", () => 1), TypeError);
  await assert.rejects(store.update("x", "not a function"), TypeError);
});

test("update() can remove a key by returning undefined, and a throwing updater writes nothing", async t => {
  const { path } = await profile(t);
  const store = createSettingsStore({ filePath: path });
  await store.patch({ theme: "dark", count: 1 });
  await store.update("theme", () => undefined);
  await assert.rejects(store.update("count", () => { throw new Error("nope"); }), /nope/u);
  assert.deepEqual(await createSettingsStore({ filePath: path }).load(), { ...base, count: 1 });
  // The queue keeps working after a failure.
  await store.update("count", prev => prev + 1);
  assert.equal(store.get().count, 2);
});

test("subscribe() hears each change with the keys that changed", async t => {
  const { path } = await profile(t);
  const store = createSettingsStore({ filePath: path });
  await store.patch({ theme: "dark", ui: { a: 1 } });
  const heard = [];
  const stop = store.subscribe((next, prev, changedKeys) => heard.push({ next, prev, changedKeys }));
  await store.patch({ theme: "dark", ui: { a: 2 }, fresh: true });
  await store.update("theme", () => undefined);
  await store.save({ ...base, ui: { a: 2 }, fresh: true });
  assert.equal(heard.length, 2, "a write that changes nothing is not announced");
  assert.deepEqual(heard[0].changedKeys.sort(), ["fresh", "ui"]);
  assert.equal(heard[0].prev.ui.a, 1);
  assert.equal(heard[0].next.ui.a, 2);
  assert.deepEqual(heard[1].changedKeys, ["theme"]);
  assert.ok(Object.isFrozen(heard[1].next) && Object.isFrozen(heard[1].prev));
  // A listener that throws never breaks the write or the other listeners.
  store.subscribe(() => { throw new Error("listener bug"); });
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args));
  await store.patch({ theme: "light" });
  assert.equal(heard.length, 3);
  assert.equal(errors.length, 1);
  stop();
  await store.patch({ theme: "blue" });
  assert.equal(heard.length, 3, "unsubscribed");
});

test("get() returns a frozen snapshot once settings are loaded", async t => {
  const { path } = await profile(t);
  await writeFile(path, JSON.stringify({ ...base, ui: { list: [1] } }));
  const store = createSettingsStore({ filePath: path });
  assert.throws(() => store.get(), /not loaded/u);
  await store.load();
  const snapshot = store.get();
  assert.deepEqual(snapshot, { ...base, ui: { list: [1] } });
  assert.ok(Object.isFrozen(snapshot) && Object.isFrozen(snapshot.ui) && Object.isFrozen(snapshot.ui.list));
  assert.throws(() => { snapshot.ui.list.push(2); }, TypeError);
  assert.equal(store.get(), snapshot, "the same object until something changes");
  await store.patch({ theme: "dark" });
  assert.equal(store.get().theme, "dark");
  assert.equal(snapshot.theme, undefined, "older snapshots never change");
});

test("patch() and update() keep the damage-recovery behaviour", async t => {
  const { directory, path } = await profile(t);
  await writeFile(path, "{broken");
  const store = createSettingsStore({ filePath: path, now: () => Date.UTC(2026, 11, 9, 10, 15, 30) });
  await store.patch({ theme: "dark" });
  assert.equal(JSON.parse(await readFile(path, "utf8")).theme, "dark");
  assert.equal(await readFile(join(directory, "settings.json.corrupt-20261209T101530"), "utf8"), "{broken");
  assert.equal(store.takeRecovery().restoredFromBackup, false);
});

