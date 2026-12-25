import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSessionStore, sanitizeSession, sessionFromState } from "../session-store.mjs";

async function tempFile(t) {
  const dir = await mkdtemp(join(tmpdir(), "fox-session-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "session.json");
}

test("retries a failed session write on the next flush", async t => {
  const root = await tempFile(t);
  await writeFile(root, "blocks the parent directory");
  const filePath = join(root, "session.json");
  const store = createSessionStore({ filePath, setTimer: () => 1, clearTimer() {} });
  store.schedule({ tabs: [{ url: "https://saved.example/" }] });
  assert.equal(store.flush(), false);
  assert.equal(store.flush(), false);
  await rm(root);
  assert.equal(store.flush(), true);
  assert.equal(store.load().tabs[0].url, "https://saved.example/");
  assert.equal(store.flush(), false);
});

test("retries failed saves on scheduled flushes and lets the newest session win", async t => {
  const filePath = await tempFile(t);
  await mkdir(filePath);
  let tick;
  const store = createSessionStore({ filePath, setTimer: fn => { tick = fn; return 1; }, clearTimer() {} });
  store.schedule({ tabs: [{ url: "https://old.example/" }] });
  assert.equal(tick(), false);
  await rm(filePath, { recursive: true });
  assert.equal(store.flush(), true);
  await rm(filePath);
  await mkdir(filePath);
  store.schedule({ tabs: [{ url: "https://old.example/" }] });
  assert.equal(tick(), false);
  store.schedule({ tabs: [{ url: "https://new.example/" }] });
  await rm(filePath, { recursive: true });
  assert.equal(tick(), true);
  assert.equal(store.load().tabs[0].url, "https://new.example/");
});

test("removes its temporary file after a failed session rename", async t => {
  const filePath = await tempFile(t);
  await mkdir(filePath);
  const store = createSessionStore({ filePath, setTimer: () => 1, clearTimer() {} });
  store.schedule({ tabs: [{ url: "https://saved.example/" }] });
  assert.equal(store.flush(), false);
  assert.deepEqual(await readdir(join(filePath, "..")), ["session.json"]);
  await rm(filePath, { recursive: true });
  assert.equal(store.flush(), true);
});

test("keeps web tabs, drops new-tab and unsafe entries, and remaps the active tab", () => {
  const session = sanitizeSession({
    activeIndex: 3,
    tabs: [
      { url: "https://a.example/", title: "A", zoom: 1.25, pinned: true },
      { url: "", title: "New tab" },
      { url: "javascript:alert(1)" },
      { url: "https://b.example/page", title: "B", zoom: 7 }
    ]
  });
  assert.deepEqual(session, {
    activeIndex: 1,
    tabs: [
      { url: "https://a.example/", title: "A", zoom: 1.25, pinned: true, workspaceId: "default" },
      { url: "https://b.example/page", title: "B", zoom: 1, pinned: false, workspaceId: "default" }
    ]
  });
  assert.deepEqual(sanitizeSession(null), { tabs: [], activeIndex: 0 });
});

test("builds a session from tab-manager state", () => {
  const session = sessionFromState({
    activeTabId: "b",
    tabs: [{ id: "a", url: "https://a.example/", title: "A", zoom: 1 }, { id: "b", url: "https://b.example/", title: "B", zoom: 1.1 }]
  });
  assert.equal(session.activeIndex, 1);
  assert.equal(session.tabs[1].zoom, 1.1);
});

test("debounces writes, flushes on demand, and survives a missing or corrupt file", async t => {
  const filePath = await tempFile(t);
  const timers = [];
  const store = createSessionStore({ filePath, setTimer: fn => { timers.push(fn); return timers.length; }, clearTimer() {} });
  assert.deepEqual(store.load(), { tabs: [], activeIndex: 0 });

  store.schedule({ tabs: [{ url: "https://a.example/" }], activeIndex: 0 });
  store.schedule({ tabs: [{ url: "https://a.example/" }, { url: "https://b.example/" }], activeIndex: 1 });
  assert.equal(store.flush(), true);
  assert.equal(store.flush(), false);
  assert.equal(JSON.parse(await readFile(filePath, "utf8")).tabs.length, 2);
  assert.equal(store.load().activeIndex, 1);

  await writeFile(filePath, "{not json");
  assert.deepEqual(store.load(), { tabs: [], activeIndex: 0 });
});

test("keeps valid workspace IDs and falls back to the default workspace", () => {
  const session = sanitizeSession({ tabs: [
    { url: "https://a.example/", workspaceId: "work-1" },
    { url: "https://b.example/", workspaceId: "../evil" }
  ] });
  assert.deepEqual(session.tabs.map(tab => tab.workspaceId), ["work-1", "default"]);
});

test("saves a split pair by position and drops it when a side can't be restored", () => {
  const state = { activeTabId: "b", tabs: [
    { id: "a", url: "https://a.example/" }, { id: "blank", url: "" }, { id: "b", url: "https://b.example/" }
  ] };
  assert.deepEqual(sessionFromState(state, { left: "a", right: "b" }).split, { left: 0, right: 1 });
  assert.equal(sessionFromState(state, { left: "a", right: "blank" }).split, undefined);
  assert.equal(sessionFromState(state).split, undefined);
});

test("saves tab groups with the session and drops empty or pinned ones", () => {
  const session = sessionFromState({
    activeTabId: "a",
    groups: [{ id: "g1", name: "Trip", color: "green", collapsed: true }, { id: "g2", name: "Empty", color: "red" }],
    tabs: [
      { id: "p", url: "https://pinned.example/", pinned: true, groupId: "g2" },
      { id: "a", url: "https://a.example/", groupId: "g1" },
      { id: "b", url: "https://b.example/", groupId: "g1" },
      { id: "c", url: "https://c.example/" }
    ]
  });
  assert.deepEqual(session.groups, [{ name: "Trip", color: "green", collapsed: true }]);
  assert.deepEqual(session.tabs.map(tab => tab.group), [undefined, 0, 0, undefined]);
  assert.deepEqual(sanitizeSession({ tabs: [{ url: "https://x.example/", group: 3 }], groups: [] }).tabs[0].group, undefined);
});

test("never saves private tabs", () => {
  const session = sessionFromState({
    activeTabId: "a",
    tabs: [{ id: "a", url: "https://a.example/" }, { id: "p", url: "https://secret.example/", workspaceId: "private" }]
  });
  assert.deepEqual(session.tabs.map(tab => tab.url), ["https://a.example/"]);
});

test("keeps other windows' tabs and drops empty or nested windows", () => {
  const session = sanitizeSession({
    tabs: [{ url: "https://mail.example/" }],
    activeIndex: 0,
    extraWindows: [
      { tabs: [{ url: "https://maps.example/" }, { url: "javascript:alert(1)" }], activeIndex: 1, extraWindows: [{ tabs: [{ url: "https://nested.example/" }] }] },
      { tabs: [] }
    ]
  });
  assert.equal(session.extraWindows.length, 1);
  assert.deepEqual(session.extraWindows[0].tabs.map(tab => tab.url), ["https://maps.example/"]);
  assert.equal(session.extraWindows[0].activeIndex, 0);
  assert.equal(session.extraWindows[0].extraWindows, undefined);
  assert.equal(sanitizeSession({ tabs: [{ url: "https://a.example/" }] }).extraWindows, undefined);
});

test("saves and reloads split ratios while remapping tab positions", async t => {
  const state = { activeTabId: "b", tabs: [
    { id: "a", url: "https://a.example/" }, { id: "blank", url: "" }, { id: "b", url: "https://b.example/" }
  ] };
  const session = sessionFromState(state, { left: "a", right: "b", ratio: 0.65 });
  assert.deepEqual(session.split, { left: 0, right: 1, ratio: 0.65 });
  const store = createSessionStore({ filePath: await tempFile(t), setTimer: () => 1, clearTimer() {} });
  store.schedule(session);
  assert.equal(store.flush(), true);
  assert.deepEqual(store.load().split, session.split);
  for (const ratio of [NaN, Infinity, "0.6", null, 0.09, 0.91]) {
    assert.equal(sanitizeSession({ ...session, split: { left: 0, right: 1, ratio } }).split.ratio, undefined);
  }
  for (const ratio of [0.1, 0.5, 0.9]) {
    assert.equal(sanitizeSession({ ...session, split: { left: 0, right: 1, ratio } }).split.ratio, ratio);
  }
});

test("recovers the previous good save for corrupt, missing, unreadable, or sanitized-empty main files", async t => {
  const filePath = await tempFile(t);
  const store = createSessionStore({ filePath, setTimer: () => 1, clearTimer() {} });
  for (const name of ["previous", "latest"]) {
    store.schedule({ tabs: [{ url: `https://${name}.example/` }] });
    assert.equal(store.flush(), true);
  }
  assert.equal(JSON.parse(await readFile(`${filePath}.bak`, "utf8")).tabs[0].url, "https://previous.example/");
  for (const content of ["{broken", JSON.stringify({ tabs: [{ url: "javascript:bad" }] })]) {
    await writeFile(filePath, content);
    assert.equal(store.load().tabs[0]?.url, "https://previous.example/");
    assert.equal(store.load().recovered, true);
  }
  await rm(filePath);
  assert.equal(store.load().recovered, true);
  await mkdir(filePath);
  assert.equal(store.load().recovered, true);
  await rm(filePath, { recursive: true });
  await writeFile(filePath, "{broken");
  store.schedule({ tabs: [{ url: "https://next.example/" }] });
  assert.equal(store.flush(), true);
  assert.equal(JSON.parse(await readFile(`${filePath}.bak`, "utf8")).tabs[0].url, "https://previous.example/");
});

test("does not recover a deliberately empty saved session", async t => {
  const filePath = await tempFile(t);
  const store = createSessionStore({ filePath, setTimer: () => 1, clearTimer() {} });
  store.schedule({ tabs: [{ url: "https://previous.example/" }] });
  store.flush();
  store.schedule({ tabs: [] });
  store.flush();
  assert.equal(JSON.parse(await readFile(filePath, "utf8")).cleared, true);
  assert.deepEqual(store.load().tabs, []);
  assert.notEqual(store.load().recovered, true);
});

test("history round trips around the active entry with caps and no page data", async t => {
  const entries = Array.from({ length: 35 }, (_, i) => ({ url: `https://history.example/${i}`, title: "T".repeat(250), pageState: "SECRET", form: "SECRET" }));
  entries.splice(14, 0, { url: "javascript:bad" });
  entries.splice(15, 0, { url: "https://history.example/" + "x".repeat(2048) });
  const store = createSessionStore({ filePath: await tempFile(t), setTimer: () => 1, clearTimer() {} });
  store.schedule({ tabs: [{ url: entries[22].url, history: { entries, index: 22 } }] });
  store.flush();
  const history = store.load().tabs[0].history;
  assert.equal(history.entries.length, 20);
  assert.equal(history.index, 10);
  assert.equal(history.entries[history.index].url, "https://history.example/20");
  assert.equal(history.entries[0].url, "https://history.example/10");
  assert.equal(history.entries.at(-1).url, "https://history.example/29");
  assert.ok(history.entries.every(entry => entry.title.length === 200 && Object.keys(entry).sort().join() === "title,url"));
  assert.equal(sanitizeSession({ tabs: [{ url: "https://a.example/", history: { entries, index: 14 } }] }).tabs[0].history, undefined);
  for (const index of [-1, 99, 0.5, "2"]) {
    assert.equal(sanitizeSession({ tabs: [{ url: "https://a.example/", history: { entries, index } }] }).tabs[0].history, undefined);
  }
  const tail = sanitizeSession({ tabs: [{ url: entries.at(-1).url, history: { entries, index: entries.length - 1 } }] }).tabs[0].history;
  assert.equal(tail.index, 19);
  assert.equal(tail.entries.length, 20);
});

test("an old-format session without history still loads", async t => {
  const filePath = await tempFile(t);
  await writeFile(filePath, JSON.stringify({ tabs: [{ url: "https://old.example/", title: "Old", pinned: true }], activeIndex: 0 }));
  const saved = createSessionStore({ filePath }).load();
  assert.equal(saved.tabs[0].url, "https://old.example/");
  assert.equal(saved.tabs[0].pinned, true);
  assert.equal(saved.tabs[0].history, undefined);
});

test("collects history only for normal tabs and strips private page data before saving", () => {
  const visited = [];
  const session = sessionFromState({ tabs: [
    { id: "normal", url: "https://normal.example/" },
    { id: "private", url: "https://secret.example/", workspaceId: "private" }
  ] }, null, id => {
    visited.push(id);
    return { entries: [{ url: "https://normal.example/", title: "Normal", pageState: "SECRET" }], index: 0 };
  });
  assert.deepEqual(visited, ["normal"]);
  assert.deepEqual(session.tabs[0].history, { entries: [{ url: "https://normal.example/", title: "Normal" }], index: 0 });
});

test("backup writes sanitize old files so private tabs and page state never enter the backup", async t => {
  const filePath = await tempFile(t);
  await writeFile(filePath, JSON.stringify({ tabs: [
    { url: "https://normal.example/", history: { entries: [{ url: "https://normal.example/", pageState: "SECRET" }], index: 0 } },
    { url: "https://SECRET.example/", workspaceId: "private" }
  ] }));
  const store = createSessionStore({ filePath, setTimer: () => 1, clearTimer() {} });
  store.schedule({ tabs: [{ url: "https://next.example/" }] });
  assert.equal(store.flush(), true);
  assert.ok(!(await readFile(`${filePath}.bak`, "utf8")).includes("SECRET"));
});

test("100 tabs with maximum-length history stay below 2 MB and retain the active entry", () => {
  const prefix = "https://size.example/";
  const entries = Array.from({ length: 20 }, (_, i) => ({ url: prefix + String(i).padStart(2048 - prefix.length, "x"), title: "T".repeat(200) }));
  const session = sanitizeSession({ tabs: Array.from({ length: 100 }, () => ({ url: entries[10].url, history: { entries, index: 10 } })) });
  assert.ok(Buffer.byteLength(JSON.stringify(session)) < 1_600_000);
  assert.equal(session.tabs[0].history.entries[session.tabs[0].history.index].url, entries[10].url);
  assert.ok(session.tabs[0].history.entries.length <= 20);
});

test("a session given as a function is built when the debounce runs, not on every call", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-session-lazy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, "session.json");
  let fire = null;
  const store = createSessionStore({ filePath, setTimer: callback => { fire = callback; return 1; }, clearTimer() {} });
  let builds = 0;
  let url = "https://one.example/";
  const build = () => { builds++; return { tabs: [{ url }], activeIndex: 0 }; };
  store.schedule(build);
  store.schedule(build);
  assert.equal(builds, 0);
  assert.equal(store.pending(), true);
  url = "https://two.example/";
  fire();
  assert.equal(builds, 1);
  assert.equal(store.load().tabs[0].url, "https://two.example/", "the latest state is saved");
  assert.equal(store.pending(), false);

  // With nothing left to describe (every window gone) the saved file stays as it is.
  store.schedule(() => null);
  assert.equal(store.flush(), false);
  assert.equal(store.pending(), false);
  assert.equal(store.load().tabs[0].url, "https://two.example/");
});

test("main.mjs builds the session inside the store's timer and saves a closing window while it still exists", () => {
  const main = readFileSync(new URL("../main.mjs", import.meta.url), "utf8");
  const save = main.slice(main.indexOf("function saveSession()"), main.indexOf("function restoreTabs("));
  assert.match(save, /sessionStore\?\.schedule\(\(\) => /u);
  assert.match(main, /window\.on\("close", \(\) => \{[\s\S]{0,500}isOnlyNormalWindow\(win\)[\s\S]{0,200}sessionStore\.flush\(\)/u);
});
