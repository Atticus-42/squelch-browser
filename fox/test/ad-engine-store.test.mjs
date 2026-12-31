import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { AD_ENGINE_FORMAT } from "../ad-engine.mjs";
import { createAdEngineStore, packBlocker } from "../ad-engine-store.mjs";
import { createFilterListStore } from "../content-blocker.mjs";

const LIST = "[Adblock Plus 2.0]\n||ads.example.net^\n@@||ads.example.net/player.js\n/banner/ads.js\n##.ad-box\nnews.example.com##.local-ad\nplain.example.com##.own-ad\n@@||plain.example.com^$generichide\n||pop.example.net^$popup\n";
const TRACKERS = "[Adblock Plus 2.0]\n||count.example.net^\n";
const request = (url, page = "https://news.example.com/") => ({ url, pageUrl: page, resourceType: "script" });

async function setup(t, { build, text = LIST } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "fox-engine-"));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  const writeLists = async value => {
    await writeFile(join(directory, "easylist.txt"), value);
    await writeFile(join(directory, "easyprivacy.txt"), TRACKERS);
  };
  if (text) await writeLists(text);
  const lists = createFilterListStore({ directory, fetchImpl: async () => { throw new Error("offline"); } });
  let builds = 0;
  const built = [];
  const make = (options = {}) => createAdEngineStore({
    lists, directory, onBuilt: blocker => built.push(blocker), ...options,
    build: build ?? (async () => { builds++; return packBlocker(await lists.texts()); })
  });
  return { directory, lists, make, built, writeLists, builds: () => builds };
}

test("the first start protects at once with the simple rules, then swaps in the full engine", async t => {
  const { make, built, builds } = await setup(t);
  const store = make();
  const first = await store.load();
  assert.equal(first.judge(request("https://ads.example.net/a.js")).category, "ads");
  assert.equal(first.judge(request("https://any.example.org/banner/ads.js")).category, null, "path rules need the engine");
  await store.settled();
  assert.equal(builds(), 1);
  assert.equal(built.length, 1);
  assert.deepEqual([first.full, built[0].full], [false, true], "Shield says which rules are in use");
  assert.equal(built[0].judge(request("https://any.example.org/banner/ads.js")).category, "ads");
  assert.equal(built[0].judge(request("https://ads.example.net/player.js")).category, null);
  assert.equal(built[0].judge(request("https://count.example.net/a.js")).category, "trackers");
});

test("the next start uses the saved engine without building", async t => {
  const { make, builds } = await setup(t);
  const before = make();
  await before.load();
  await before.settled();
  const store = make();
  const blocker = await store.load();
  await store.settled();
  assert.equal(builds(), 1);
  assert.equal(blocker.judge(request("https://any.example.org/banner/ads.js")).category, "ads");
  assert.equal(blocker.isAdUrl("https://ads.example.net/"), true);
  assert.equal(blocker.popupSize, 1);
  assert.match(blocker.cosmeticCss("news.example.com"), /\.ad-box[^]*\.local-ad/u);
});

test("a refresh keeps the full engine in use until the new one is ready", async t => {
  const { make, writeLists, built } = await setup(t);
  const store = make();
  await store.load();
  await store.settled();
  await writeLists(`${LIST}||newer.example.net^\n`);
  assert.equal(await store.load(), null, "nothing to swap in yet");
  await store.settled();
  assert.equal(built.length, 2);
});

test("changed lists are built again and only the newest copy is kept", async t => {
  const { make, writeLists, directory, built } = await setup(t);
  const store = make();
  await store.load();
  await store.settled();
  await writeLists(`${LIST}||newer.example.net^\n`);
  await store.load();
  await store.settled();
  assert.equal(built.at(-1).judge(request("https://newer.example.net/a.js")).category, "ads");
  assert.equal((await readdir(directory)).filter(name => name.startsWith("ad-engine")).length, 1);
});

test("a damaged saved engine is built again", async t => {
  const { make, directory, builds } = await setup(t);
  const store = make();
  await store.load();
  await store.settled();
  const file = join(directory, (await readdir(directory)).find(name => name.startsWith("ad-engine")));
  const bytes = await readFile(file);
  bytes[bytes.length >> 1] ^= 255;
  await writeFile(file, bytes);
  const again = make();
  assert.equal((await again.load()).judge(request("https://ads.example.net/a.js")).category, "ads");
  await again.settled();
  assert.equal(builds(), 2);
});

test("when the engine can't be built, the simple rules stay in use", async t => {
  const errors = t.mock.method(console, "error", () => {});
  const { make, built } = await setup(t, { build: async () => { throw new Error("no memory"); } });
  const store = make();
  assert.equal((await store.load()).judge(request("https://ads.example.net/a.js")).category, "ads");
  await store.settled();
  assert.equal(built.length, 0);
  assert.equal(errors.mock.callCount(), 2, "one for each try");
});

test("a build that fails once is tried again; an unreadable one too, but only once", async t => {
  let tries = 0;
  const failing = await setup(t, { build: async () => {
    if (++tries === 1) throw new Error("the worker stopped early");
    return packBlocker([{ name: "easylist", text: LIST }]);
  } });
  await (async store => { await store.load(); await store.settled(); })(failing.make());
  assert.equal(tries, 2);
  assert.equal(failing.built.length, 1);
  assert.equal(failing.built[0].judge(request("https://any.example.org/banner/ads.js")).category, "ads");

  let bad = 0;
  const damaged = await setup(t, { build: async () => { bad++; return new Uint8Array(64); } });
  await (async store => { await store.load(); await store.settled(); })(damaged.make());
  assert.equal(bad, 2);
  assert.equal(damaged.built.length, 0);
});

test("a build that was overtaken by newer lists is thrown away, and only one runs at a time", async t => {
  // Each takes about 200 MB for a moment.
  const waiting = [];
  const { make, built, writeLists } = await setup(t, { build: () => new Promise(resolve => waiting.push(resolve)) });
  const pause = () => new Promise(resolve => setTimeout(resolve, 30));
  const store = make();
  await store.load();
  await writeLists(`${LIST}||newer.example.net^\n`);
  await store.load();
  await writeLists(`${LIST}||newest.example.net^\n||one.example.net^\n`);
  await store.load();
  await pause();
  assert.equal(waiting.length, 1, "the others wait for the first");
  waiting[0](packBlocker([{ text: "||first.example.net^" }]));
  while (waiting.length < 2) await pause();
  waiting[1](packBlocker([{ text: "||second.example.net^" }]));
  await store.settled();
  assert.equal(waiting.length, 2, "the lists in between were never built");
  assert.equal(built.length, 1);
  assert.equal(built[0].judge(request("https://second.example.net/a.js")).category, "ads");
});

test("an engine overtaken by newer lists before it is saved isn't saved any more", async t => {
  // Saving it late could remove the newer one's file.
  const waiting = [];
  const { make, directory, lists } = await setup(t, { build: () => new Promise(resolve => waiting.push(resolve)) });
  let second = null;
  const store = make({ onBuilt: () => {
    if (second) return;
    writeFileSync(join(directory, "easylist.txt"), `${LIST}||newer.example.net^\n`);
    second = store.load();
  } });
  const saved = async () => (await readdir(directory)).filter(name => name.startsWith("ad-engine"));
  await store.load();
  waiting[0](packBlocker(await lists.texts()));
  while (waiting.length < 2) await new Promise(resolve => setTimeout(resolve, 5));
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.deepEqual(await saved(), []);
  waiting[1](packBlocker(await lists.texts()));
  await store.settled();
  assert.deepEqual(await saved(), [`ad-engine-${AD_ENGINE_FORMAT}-${await lists.sourceKey()}.bin`]);
});

test("nothing to load without any list", async t => {
  const { make, builds } = await setup(t, { text: null });
  const store = make();
  assert.equal(await store.load(), null);
  await store.settled();
  assert.equal(builds(), 0);
});

test("a page the lists ask not to touch keeps the general hiding rules off, not its own", async t => {
  const { make } = await setup(t);
  const store = make();
  await store.load();
  await store.settled();
  const css = (await store.load()).cosmeticCss("plain.example.com", "https://plain.example.com/");
  assert.doesNotMatch(css, /\.ad-box/u);
  assert.match(css, /\.own-ad/u);
});

test("builds in a worker, away from the browser's own thread", async t => {
  const { directory, lists } = await setup(t);
  const { buildInWorker } = await import("../ad-engine-store.mjs");
  const built = [];
  const store = createAdEngineStore({ lists, directory, onBuilt: blocker => built.push(blocker), build: buildInWorker({ directory }) });
  await store.load();
  await store.settled();
  assert.equal(built[0].judge(request("https://any.example.org/banner/ads.js")).category, "ads");
});
