import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createBlockerLoader } from "../blocker-loader.mjs";
import { createFilterListStore } from "../content-blocker.mjs";
import { createPageStyles } from "../page-styles.mjs";

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const LISTS = [{ name: "one", url: "https://lists.example/one.txt" }, { name: "two", url: "https://lists.example/two.txt" }];
const list = host => `[Adblock Plus 2.0]\n||${host}^\n`;
const DAY = 24 * 60 * 60 * 1000;

async function cachedStore(t, { ages = {}, fetchImpl }) {
  const directory = await mkdtemp(join(tmpdir(), "fox-loader-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [name, days] of Object.entries(ages)) {
    const path = join(directory, `${name}.txt`);
    await writeFile(path, list(`old-${name}.example`));
    const at = new Date(Date.now() - days * DAY);
    await utimes(path, at, at);
  }
  return { directory, read: name => readFile(join(directory, `${name}.txt`), "utf8"), store: createFilterListStore({ directory, lists: LISTS, fetchImpl }) };
}
const blocks = (blocker, host) => blocker.shouldBlock({ url: `https://${host}/x.js`, pageUrl: "https://news.example/", resourceType: "script" });

test("the saved lists are in use while their update is still downloading, and the new ones are swapped in", async t => {
  const answer = deferred();
  const { store } = await cachedStore(t, { ages: { one: 10, two: 10 }, fetchImpl: async url => { await answer.promise; return { ok: true, text: async () => list(url.includes("one") ? "new-one.example" : "new-two.example") }; } });
  const loaded = [];
  const loader = createBlockerLoader({ stores: { filters: store }, wanted: async () => ({ filters: true }), onLoaded: (_name, blocker) => loaded.push(blocker) });
  const job = loader.load();
  await loader.hold();
  assert.equal(loaded.length, 1, "protection is on before any download has answered");
  assert.equal(blocks(loaded[0], "old-one.example"), true);
  assert.equal(loader.hold(), null, "later pages don't wait");
  answer.resolve();
  await job;
  assert.equal(loaded.length, 2);
  assert.equal(blocks(loaded[1], "new-one.example"), true);
});

test("a failing list is retried alone, and its saved copy survives every kind of failure", async t => {
  const failures = {
    offline: async () => { throw new Error("offline"); },
    "server error": async () => ({ ok: false, text: async () => list("x.example") }),
    "a web page": async () => ({ ok: true, text: async () => "<html>Sign in to Wi-Fi</html>" }),
    "a heading without rules": async () => ({ ok: true, text: async () => "[Adblock Plus 2.0]\n! Title: list\n" }),
    "cut off": async () => ({ ok: true, text: async () => { throw new Error("terminated"); } })
  };
  for (const [name, fail] of Object.entries(failures)) {
    const asked = [];
    const { store, read, directory } = await cachedStore(t, { ages: { one: 1, two: 10 }, fetchImpl: async url => { asked.push(url); return fail(); } });
    const before = (await stat(join(directory, "two.txt"))).mtimeMs;
    assert.equal(await store.update(), false, name);
    assert.deepEqual(asked, ["https://lists.example/two.txt"], `${name}: the fresh list is not downloaded again`);
    assert.equal(await read("two"), list("old-two.example"), name);
    assert.equal((await stat(join(directory, "two.txt"))).mtimeMs, before, `${name}: still due next time`);
    assert.equal(blocks(await store.load(), "old-two.example"), true, name);
  }
});

test("one failing list doesn't stop another from updating, and a person can still update them all", async t => {
  const asked = [];
  const { store, read } = await cachedStore(t, { ages: { one: 10, two: 1 }, fetchImpl: async url => { asked.push(url); if (url.includes("one")) throw new Error("down"); return { ok: true, text: async () => list("new-two.example") }; } });
  assert.equal(await store.update({ force: true }), true);
  assert.equal(asked.length, 2);
  assert.equal(await read("one"), list("old-one.example"));
  assert.equal(await read("two"), list("new-two.example"));
});

test("a page is held for a limited time when reading the lists hangs, and never again", async () => {
  const loader = createBlockerLoader({ stores: { filters: { load: () => new Promise(() => {}), update: async () => false } }, wanted: async () => ({}), onLoaded() {}, holdLimitMs: 30 });
  assert.equal(loader.hold(), null, "nothing to wait for before loading starts");
  void loader.load();
  const started = Date.now();
  await loader.hold();
  assert.ok(Date.now() - started < 1000);
  assert.equal(loader.hold(), null);
});

test("a list set that can't be parsed releases the page and leaves the other sets working", async t => {
  t.mock.method(console, "error", () => {});
  const loaded = [];
  const loader = createBlockerLoader({
    stores: { filters: { load: async () => { throw new Error("bad rule"); }, update: async () => false }, cookies: { load: async () => "cookies", update: async () => false } },
    wanted: async () => ({ filters: true, cookies: true }), onLoaded: name => loaded.push(name), onSettled: async () => { throw new Error("no window yet"); }
  });
  await loader.load();
  assert.deepEqual(loaded, ["cookies"]);
  assert.equal(loader.hold(), null);
});

test("with nothing saved, a page isn't kept waiting for the first download", async t => {
  const { store } = await cachedStore(t, { fetchImpl: () => new Promise(() => {}) });
  const loader = createBlockerLoader({ stores: { filters: store }, wanted: async () => ({ filters: true }), onLoaded() {}, holdLimitMs: 60_000 });
  void loader.load();
  await loader.hold();
  assert.equal(loader.hold(), null);
});

test("lists of a protection that is off are not downloaded", async () => {
  const updated = [];
  const store = name => ({ load: async () => null, update: async ({ force }) => { updated.push([name, force]); return false; } });
  const loader = createBlockerLoader({ stores: { filters: store("filters"), cookies: store("cookies") }, wanted: async () => ({ filters: true, cookies: false }), onLoaded() {} });
  await loader.load();
  assert.deepEqual(updated, [["filters", false]]);
  await loader.load({ update: true });
  assert.deepEqual(updated.slice(1), [["filters", true], ["cookies", true]]);
});

test("an open page gets only the styles that arrived after it, and a new page gets them all", async () => {
  let sheets = { cookies: "c{}" };
  const inserted = [];
  const contents = { isDestroyed: () => false, getURL: () => "https://news.example/", insertCSS: async css => `key-${inserted.push(css)}` };
  const styles = createPageStyles({ sheetsFor: async () => sheets });
  await styles.refresh(contents);
  assert.deepEqual(inserted, [], "a tab with no page yet is left alone");
  await styles.navigated(contents, "https://news.example/");
  assert.deepEqual(inserted, ["c{}"]);
  sheets = { filters: "f{}", cookies: "c{}" };
  await styles.refresh(contents);
  assert.deepEqual(inserted, ["c{}", "f{}"]);
  await styles.navigated(contents, "https://news.example/next");
  assert.deepEqual(inserted.slice(2), ["f{}", "c{}"]);
});

test("styles meant for the previous page are not added to the next one", async () => {
  const gate = deferred();
  const inserted = [];
  const contents = { isDestroyed: () => false, getURL: () => "", insertCSS: async css => `key-${inserted.push(css)}` };
  const styles = createPageStyles({ sheetsFor: async url => { if (url.endsWith("/slow")) await gate.promise; return { filters: url }; } });
  const slow = styles.navigated(contents, "https://a.example/slow");
  await styles.navigated(contents, "https://b.example/");
  gate.resolve();
  await slow;
  await tick();
  assert.deepEqual(inserted, ["https://b.example/"]);
});

test("a new PC starts with the lists that came with Squelch, and still fetches fresh ones", async t => {
  const bundled = await mkdtemp(join(tmpdir(), "fox-starter-"));
  t.after(() => rm(bundled, { recursive: true, force: true }));
  for (const { name } of LISTS) await writeFile(join(bundled, `${name}.txt`), list(`starter-${name}.example`));
  const { directory } = await cachedStore(t, {});
  let online = false;
  const store = createFilterListStore({ directory, bundled, lists: LISTS, fetchImpl: async url => { if (!online) throw new Error("offline"); return { ok: true, text: async () => list(url.includes("one") ? "new-one.example" : "new-two.example") }; } });
  const first = await store.load();
  assert.equal(blocks(first, "starter-one.example") && blocks(first, "starter-two.example"), true);
  assert.equal(await store.needsUpdate(), true, "the starter copies never count as fresh");
  assert.equal(await store.update(), false);
  assert.equal(blocks(await store.load(), "starter-one.example"), true, "still protected while offline");
  online = true;
  assert.equal(await store.update(), true);
  const fresh = await store.load();
  assert.equal(blocks(fresh, "new-one.example"), true);
  assert.equal(blocks(fresh, "starter-one.example"), false, "the downloaded copy replaces the starter one");
});

test("lists that could not be downloaded are tried again after 1, 5 and 30 minutes, then with the regular check", async t => {
  let online = false;
  let asked = 0;
  const { store } = await cachedStore(t, { fetchImpl: async () => { asked++; if (!online) throw new Error("offline"); return { ok: true, text: async () => list("new.example") }; } });
  const loader = createBlockerLoader({ stores: { filters: store }, wanted: async () => ({ filters: true }), onLoaded() {} });
  const waits = [];
  let fire = null;
  const setTimer = (run, ms) => { waits.push(ms / 60_000); fire = run; return {}; };
  await loader.load();
  await loader.keepFresh({ setTimer });
  for (let i = 0; i < 4; i++) await fire();
  assert.deepEqual(waits, [1, 5, 30, 360, 360]);
  online = true;
  asked = 0;
  await fire();
  assert.equal(asked, 2);
  assert.equal(await store.needsUpdate(), false);
  await fire();
  assert.equal(asked, 2, "fresh lists are left alone");
  assert.deepEqual(waits.slice(5), [360, 360]);
});

test("nothing is fetched again for protection that is switched off", async t => {
  const { store } = await cachedStore(t, { fetchImpl: async () => { throw new Error("asked"); } });
  const loader = createBlockerLoader({ stores: { filters: store }, wanted: async () => ({ filters: false }), onLoaded() {} });
  const waits = [];
  await loader.load();
  await loader.keepFresh({ setTimer: (_run, ms) => { waits.push(ms / 60_000); return {}; } });
  assert.deepEqual(waits, [360]);
});

test("lists that came with a newer Squelch win over older downloaded ones, never over fresher ones", async t => {
  const bundled = await mkdtemp(join(tmpdir(), "fox-starter-"));
  t.after(() => rm(bundled, { recursive: true, force: true }));
  const { directory } = await cachedStore(t, { ages: { one: 30, two: 1 } });
  for (const { name } of LISTS) {
    const path = join(bundled, `${name}.txt`);
    await writeFile(path, list(`starter-${name}.example`));
    const at = new Date(Date.now() - 5 * DAY);
    await utimes(path, at, at);
  }
  const store = createFilterListStore({ directory, bundled, lists: LISTS, fetchImpl: async () => { throw new Error("offline"); } });
  const blocker = await store.load();
  assert.equal(blocks(blocker, "starter-one.example"), true, "30 days old against 5");
  assert.equal(blocks(blocker, "old-two.example"), true, "1 day old against 5");
  assert.equal(blocks(blocker, "starter-two.example"), false);
});
