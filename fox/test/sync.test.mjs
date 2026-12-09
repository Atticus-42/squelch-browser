import test from "node:test";
import assert from "node:assert/strict";

import {
  acceptSetting, cleanDevicePayload, createFolderHeader, localItems, mergeHistory, mergeType, openDevice, recordsFor,
  sealDevice, stableJson, unlockFolder, updateLedger
} from "../sync.mjs";

const DAY = 24 * 60 * 60 * 1000;

test("a sync folder unlocks only with its passphrase, and device files round-trip", async () => {
  const { key, header } = await createFolderHeader("correct horse battery");
  const again = await unlockFolder(JSON.parse(JSON.stringify(header)), "correct horse battery");
  assert.deepEqual(again, key);
  await assert.rejects(unlockFolder(header, "wrong passphrase!"), /Wrong sync passphrase/u);
  await assert.rejects(createFolderHeader("short"), /at least 10/u);
  await assert.rejects(unlockFolder({ format: "nope" }, "x"), /isn't a Squelch sync file/u);
  const file = sealDevice(key, { deviceId: "pc-1", hello: "world" });
  assert.equal(JSON.stringify(file).includes("world"), false, "nothing readable in the file");
  assert.deepEqual(openDevice(key, file), { deviceId: "pc-1", hello: "world" });
  const tampered = { ...file, data: Buffer.from("x".repeat(20)).toString("base64") };
  assert.throws(() => openDevice(key, tampered));
});

test("stable JSON ignores key order", () => {
  assert.equal(stableJson({ b: 1, a: [2, { d: 1, c: 2 }] }), stableJson({ a: [2, { c: 2, d: 1 }], b: 1 }));
});

test("turns local data into keyed items; history only for recent visits", () => {
  const now = () => 100 * DAY;
  const bookmarks = localItems("bookmarks", [{ id: "1", url: "https://a.example/", title: "A", folder: "Work", createdAt: 1 }]);
  assert.deepEqual([...bookmarks], [["https://a.example/\u0000Work", { url: "https://a.example/", title: "A", folder: "Work" }]]);
  const history = localItems("history", [
    { url: "https://new.example/", title: "New", visits: 2, lastVisit: 99 * DAY, times: [98 * DAY, 99 * DAY] },
    { url: "https://old.example/", title: "Old", visits: 1, lastVisit: 1 * DAY, times: [1 * DAY] }
  ], { now });
  assert.deepEqual([...history.keys()], ["https://new.example/"]);
const settings = localItems("settings", { ui: { verticalTabs: true }, stray: "ignored", certExceptions: [] });
assert.deepEqual([...settings.keys()], ["ui"], "Unknown settings and certificate data never sync");
});

test("the ledger dates changes and turns deletions into tombstones that expire", () => {
  let clock = 1000;
  const now = () => clock;
  let ledger = updateLedger({}, new Map([["a", 1], ["b", 2]]), { now });
  assert.deepEqual(ledger, { a: { hash: ledger.a.hash, at: 1000 }, b: { hash: ledger.b.hash, at: 1000 } });
  clock = 2000;
  ledger = updateLedger(ledger, new Map([["a", 1], ["b", 3]]), { now });
  assert.equal(ledger.a.at, 1000, "unchanged items keep their date");
  assert.equal(ledger.b.at, 2000, "changed items get a new date");
  clock = 3000;
  ledger = updateLedger(ledger, new Map([["b", 3]]), { now });
  assert.deepEqual(ledger.a, { deleted: true, at: 3000 });
  clock = 3000 + 61 * DAY;
  ledger = updateLedger(ledger, new Map([["b", 3]]), { now });
  assert.equal(ledger.a, undefined, "old tombstones are dropped");
  ledger = updateLedger(ledger, new Map(), { now, exists: key => key === "b" });
  assert.equal(ledger.b, undefined, "an item that only aged out of the window isn't a deletion");
});

test("records carry values for live items and tombstones for deleted ones", () => {
  const ledger = { a: { hash: "h", at: 5 }, gone: { deleted: true, at: 6 } };
  assert.deepEqual(recordsFor(ledger, new Map([["a", { x: 1 }]])), { a: { at: 5, value: { x: 1 } }, gone: { at: 6, deleted: true } });
});

test("the newest change wins, deletions travel, and older remote changes are ignored", () => {
  const current = new Map([["keep", "mine"], ["old", "mine"], ["delete-me", "x"]]);
  const ledger = { keep: { hash: "h1", at: 50 }, old: { hash: "h2", at: 10 }, "delete-me": { hash: "h3", at: 10 } };
  const remotes = [
    { keep: { at: 40, value: "theirs" }, old: { at: 20, value: "theirs-newer" }, "delete-me": { at: 30, deleted: true }, fresh: { at: 5, value: "new item" } },
    { old: { at: 15, value: "stale" }, fresh: { at: 7, value: "newer new item" } }
  ];
  const { set, remove, ledger: next } = mergeType("settings", ledger, current, remotes);
  assert.deepEqual([...set], [["old", "theirs-newer"], ["fresh", "newer new item"]]);
  assert.deepEqual([...remove], ["delete-me"]);
  assert.equal(next.keep.at, 50);
  assert.equal(next.old.at, 20);
  assert.deepEqual(next["delete-me"], { deleted: true, at: 30 });
});

test("a local change after a remote deletion keeps the item", () => {
  const { set, remove } = mergeType("bookmarks", { a: { hash: "h", at: 100 } }, new Map([["a", { url: "u" }]]), [{ a: { at: 90, deleted: true } }]);
  assert.equal(set.size + remove.size, 0);
});

test("history keeps visits from every PC", () => {
  const mine = { url: "u", title: "Mine", visits: 2, lastVisit: 20, times: [10, 20] };
  const theirs = { url: "u", title: "Theirs", visits: 1, lastVisit: 30, times: [30] };
  assert.deepEqual(mergeHistory(mine, theirs), { url: "u", title: "Theirs", visits: 3, lastVisit: 30, times: [10, 20, 30] });
  const { set, ledger } = mergeType("history", { u: { hash: "h", at: 100 } }, new Map([["u", mine]]), [{ u: { at: 50, value: theirs } }]);
  assert.deepEqual(set.get("u").times, [10, 20, 30], "merged even though the local entry is newer");
  assert.equal(ledger.u.at, 100);
  // Merging again changes nothing, so PCs settle instead of ping-ponging.
  const again = mergeType("history", ledger, new Map([["u", set.get("u")]]), [{ u: { at: 50, value: theirs } }]);
  assert.equal(again.set.size, 0);
});

test("other PCs' files are cleaned before use", () => {
  assert.equal(cleanDevicePayload(null), null);
  const clean = cleanDevicePayload({
    deviceId: "pc-2", deviceName: "Laptop", updatedAt: 5,
    types: { bookmarks: { k: { at: 1, value: {} } }, evil: { x: 1 }, history: ["not", "an", "object"] },
    tabs: [{ url: "https://ok.example/", title: "OK" }, { url: "javascript:alert(1)", title: "bad" }, { url: "file:///C:/x" }]
  });
  assert.deepEqual(Object.keys(clean.types), ["bookmarks"]);
  assert.deepEqual(clean.tabs, [{ url: "https://ok.example/", title: "OK" }]);
});

test("only known settings with the right shape are applied", () => {
  assert.equal(acceptSetting("ui", { verticalTabs: true }), true);
  assert.equal(acceptSetting("workspaces", [{ id: "a" }]), true);
  assert.equal(acceptSetting("workspaces", "nope"), false);
assert.equal(acceptSetting("stray", []), false, "Unknown settings never sync");
  assert.equal(acceptSetting("memorySaverMinutes", 30), true);
  assert.equal(acceptSetting("ui", null), false);
});
