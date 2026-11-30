import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  bookmarksFromChromium, chromeTimeToMs, exportBookmarksHtml, findBrowserProfiles, historyFromChromium, parseBookmarksHtml,
  preferencesFromChromium, preferencesFromProfile, zoomFromChromiumLevel
} from "../browser-import.mjs";

async function workdir(t) {
  const dir = await mkdtemp(join(tmpdir(), "fox-import-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const CHROME_BOOKMARKS = {
  roots: {
    bookmark_bar: {
      type: "folder",
      children: [
        { type: "url", name: "Squelch", url: "https://fox.example/", date_added: "13400000000000000" },
        { type: "folder", name: "Work/School", children: [{ type: "url", name: "Docs", url: "https://docs.example/" }] },
        { type: "url", name: "Bookmarklet", url: "javascript:alert(1)" }
      ]
    },
    other: { type: "folder", children: [{ type: "url", name: "Later", url: "https://later.example/" }] },
    synced: { type: "folder", children: [] }
  }
};

test("converts Chrome timestamps and bookmark folders", () => {
  assert.equal(chromeTimeToMs("13400000000000000"), 13400000000000000 / 1000 - 11644473600000);
  assert.equal(chromeTimeToMs(0), 0);
  const list = bookmarksFromChromium(CHROME_BOOKMARKS);
  assert.deepEqual(list.map(item => [item.title, item.folder]), [["Squelch", ""], ["Docs", "Work-School"], ["Later", "Other bookmarks"]]);
  assert.ok(list[0].createdAt > 1.7e12);
});

test("finds each profile of installed Chromium browsers by its display name", async t => {
  const local = await workdir(t);
  const chrome = join(local, "Google", "Chrome", "User Data");
  for (const profile of ["Default", "Profile 1", "Profile 2"]) await mkdir(join(chrome, profile), { recursive: true });
  await writeFile(join(chrome, "Local State"), JSON.stringify({
    profile: { info_cache: { Default: { name: "Personal" }, "Profile 1": { name: "Work" }, "Profile 2": { name: "Empty" } } }
  }));
  await writeFile(join(chrome, "Default", "Bookmarks"), "{}");
  await writeFile(join(chrome, "Profile 1", "History"), "");
  const found = await findBrowserProfiles({ localAppData: local, roamingAppData: join(local, "none"), exists: existsSync });
  assert.deepEqual(found.map(profile => [profile.key, profile.label]), [
    ["chrome:Default", "Google Chrome — Personal"], ["chrome:Profile 1", "Google Chrome — Work"]
  ]);
});

test("reads recent history from a copy of the History database", async t => {
  const dir = await workdir(t);
  const db = new DatabaseSync(join(dir, "History"));
  db.exec("CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, last_visit_time INTEGER, hidden INTEGER)");
  const insert = db.prepare("INSERT INTO urls (url, title, visit_count, last_visit_time, hidden) VALUES (?, ?, ?, ?, ?)");
  insert.run("https://fox.example/", "Squelch", 5, 13434999297779488n, 0);
  insert.run("chrome://settings/", "Settings", 9, 13434999297779488n, 0);
  insert.run("https://hidden.example/", "Hidden", 1, 13434999297779488n, 1);
  db.close();
  const rows = await historyFromChromium(dir, { DatabaseSync, tempDir: dir });
  assert.deepEqual(rows.map(row => [row.url, row.visits]), [["https://fox.example/", 5]]);
  assert.ok(rows[0].lastVisit > 1.7e12);
});

test("reads and writes the bookmarks.html format other browsers use", () => {
  const firefox = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Bookmarks Toolbar</H3>
  <DL><p>
    <DT><A HREF="https://bar.example/" ADD_DATE="1700000000">On the bar</A>
    <DT><H3>Recipes &amp; food</H3>
    <DL><p><DT><A HREF="https://soup.example/">Soup</A></DL><p>
  </DL><p>
  <DT><A HREF="https://menu.example/">Loose</A>
  <DT><A HREF="place:sort=8">Smart folder</A>
</DL><p>`;
  const parsed = parseBookmarksHtml(firefox);
  assert.deepEqual(parsed.map(item => [item.title, item.folder]), [["On the bar", ""], ["Soup", "Recipes & food"], ["Loose", "Other bookmarks"]]);
  assert.equal(parsed[0].createdAt, 1700000000000);

  const exported = exportBookmarksHtml([
    { title: "A <b>", url: "https://a.example/?x=1&y=2", createdAt: 1700000000000 },
    { title: "Deep", url: "https://deep.example/", folder: "One/Two", createdAt: 1700000000000 }
  ], { now: () => 1700000000000 });
  assert.deepEqual(parseBookmarksHtml(exported).map(item => [item.title, item.url, item.folder]), [
    ["A <b>", "https://a.example/?x=1&y=2", ""], ["Deep", "https://deep.example/", "One/Two"]
  ]);
});

// A made-up Preferences file; Chrome's real one holds far more.
const CHROME_PREFERENCES = {
  intl: { accept_languages: "en-GB,en" },
  partition: { default_zoom_level: { "8f2b3a": -1.2239 } }
};

test("maps Chromium zoom levels onto Squelch's zoom steps", () => {
  assert.equal(zoomFromChromiumLevel(0), 1);
  assert.equal(zoomFromChromiumLevel(-1.2239), 0.8);
  assert.equal(zoomFromChromiumLevel(1), 1.25);
  assert.equal(zoomFromChromiumLevel(-3), 0.5);
  assert.equal(zoomFromChromiumLevel(50), null);
  assert.equal(zoomFromChromiumLevel("x"), null);
  assert.equal(zoomFromChromiumLevel(undefined), null);
  assert.equal(zoomFromChromiumLevel(null), null);
});

test("reads the default zoom from Preferences", () => {
  assert.deepEqual(preferencesFromChromium(CHROME_PREFERENCES), { defaultZoom: 0.8 });
  assert.deepEqual(preferencesFromChromium({ partition: { default_zoom_level: 1 } }), { defaultZoom: 1.25 });
  assert.deepEqual(preferencesFromChromium({ partition: { default_zoom_level: {} } }), {});
  assert.deepEqual(preferencesFromChromium({ partition: {} }), {});
  assert.deepEqual(preferencesFromChromium(null), {});
});

test("reads a profile's Preferences file and tolerates a missing or broken one", async t => {
  const dir = await workdir(t);
  assert.deepEqual(await preferencesFromProfile(dir, { tempDir: dir }), {});
  await writeFile(join(dir, "Preferences"), JSON.stringify(CHROME_PREFERENCES));
  assert.deepEqual(await preferencesFromProfile(dir, { tempDir: dir }), { defaultZoom: 0.8 });
  await writeFile(join(dir, "Preferences"), "{ not json");
  assert.deepEqual(await preferencesFromProfile(dir, { tempDir: dir }), {});
});
