import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pickTabsToArchive, archiveHours, createArchiveStore } from "../tab-archive.mjs";
import { createTabManager } from "../tabs.mjs";
import { sanitizeSession, sessionFromState } from "../session-store.mjs";

const now = 100 * 86_400_000;
const tab = (extra = {}) => ({ id: "old", url: "https://example.com/", workspaceId: "default", lastUsedAt: now - 86_400_000, safetyKnown: true, ...extra });
const pick = (tabs, extra = {}) => pickTabsToArchive({ tabs, hours: 24, now, ...extra });

test("archive intervals default to one day and accept only the offered choices", () => {
  for (const value of [undefined, null, -1, 1, "24", Infinity]) assert.equal(archiveHours(value), 24);
  for (const value of [0, 12, 24, 72, 168]) assert.equal(archiveHours(value), value);
});
test("selects only tabs at or beyond the chosen age, including other workspaces", () => {
  assert.deepEqual(pick([tab(), tab({ id: "recent", lastUsedAt: now - 86_400_000 + 1 }), tab({ id: "other", workspaceId: "work" })]), ["old", "other"]);
  assert.deepEqual(pick([tab()], { hours: 0 }), []);
  assert.deepEqual(pick([tab()], { hours: 72 }), []);
});
for (const [name, extra] of Object.entries({ pinned: { pinned: true }, audio: { audible: true }, pip: { pictureInPicture: true }, input: { unsavedInput: true }, download: { unfinishedDownload: true }, panel: { panel: true }, private: { workspaceId: "private" }, loading: { loading: true }, unknown: { safetyKnown: false }, missingTime: { lastUsedAt: undefined }, invalidTime: { lastUsedAt: NaN }, futureTime: { lastUsedAt: now + 1 }, internal: { url: "file:///local" }, unsafe: { url: "javascript:alert(1)" } })) {
  test(`keeps ${name} tabs`, () => assert.deepEqual(pick([tab(extra)]), []));
}
test("keeps active tabs, both split sides, and every private-window tab", () => {
  const tabs = [tab(), tab({ id: "left" }), tab({ id: "right" })];
  assert.deepEqual(pick(tabs, { activeTabId: "old", split: { left: "left", right: "right" } }), []);
  assert.deepEqual(pick(tabs, { isPrivate: true }), []);
});
test("archive store survives restart, keeps duplicate URLs, sanitizes, expires, caps, deletes and clears", () => {
  const dir = mkdtempSync(join(tmpdir(), "fox-archive-"));
  const filePath = join(dir, "archive.json");
  let clock = now;
  const store = () => createArchiveStore({ filePath, now: () => clock });
  try {
    const first = store();
    first.add([tab({ title: "Example", favicon: "data:image/png;base64,AA==", groupName: "Work", archivedAt: now })]);
    first.add([tab({ archivedAt: now, favicon: "https://example.com/icon.png" })]);
    assert.equal(store().list().length, 2);
    assert.equal(store().list().find(item => item.title === "Example").groupName, "Work");
    assert.ok(store().list().some(item => item.favicon === "https://example.com/icon.png"));
    const id = first.list()[0].id;
    first.remove([id]);
    assert.equal(store().list().length, 1);
    first.add([tab({ url: "file:///secret", archivedAt: now })]);
    assert.equal(first.list().length, 1);
    first.add(Array.from({ length: 510 }, (_, i) => tab({ title: String(i), archivedAt: now + i })));
    assert.equal(first.list().length, 500);
    clock += 31 * 86_400_000;
    assert.equal(store().list().length, 0);
    assert.deepEqual(JSON.parse(readFileSync(filePath, "utf8")), []);
    first.clear();
    assert.equal(store().list().length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("last use updates on activation and survives session round trips", () => {
  let clock = 100;
  const manager = createTabManager({ now: () => clock, attachPageView() {}, createWebContentsView: () => ({ webContents: { on() {}, loadURL() {}, setWindowOpenHandler() {} } }) });
  const first = manager.createTab("https://example.com/", { lastUsedAt: 50, background: true, lazy: true });
  const second = manager.createTab("https://example.org/", { lastUsedAt: 60, background: true, lazy: true });
  assert.equal(manager.getState().tabs[0].lastUsedAt, 50);
  clock = 200;
  manager.activateTab(second);
  assert.equal(manager.getState().tabs[1].lastUsedAt, 200);
  assert.equal(sanitizeSession(sessionFromState(manager.getState())).tabs[0].lastUsedAt, 50);
  clock = 300;
  manager.activateTab(first);
  assert.equal(manager.getState().tabs[0].lastUsedAt, 300);
  assert.equal(manager.getState().tabs[1].lastUsedAt, 300);
});

test("a damaged, empty or unreadable archive starts empty instead of stopping startup", () => {
  const dir = mkdtempSync(join(tmpdir(), "fox-archive-"));
  try {
    for (const content of ["not json", '[{"url": "https://exa', "", "{}"]) {
      const filePath = join(dir, "archived-tabs.json");
      writeFileSync(filePath, content);
      assert.deepEqual(createArchiveStore({ filePath, now: () => now }).list(), []);
    }
    // A folder where the file belongs fails with EISDIR, a non-damage error that used to be rethrown.
    const folder = join(dir, "as-folder.json");
    mkdirSync(folder);
    assert.deepEqual(createArchiveStore({ filePath: folder, now: () => now }).list(), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
