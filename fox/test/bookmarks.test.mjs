import test from "node:test";
import assert from "node:assert/strict";

import {
  barEntries, deleteFolder, findDuplicates, folderTree, isBookmarked, listFolders, mergeBookmarks, moveBookmarks, normalizeFolder,
  removeBookmarks, renameFolder, reorderBookmark, toggleBookmark, updateBookmark
} from "../bookmarks.mjs";

test("bookmarks retain navigable HTTP(S) URLs and remove the same URL when toggled again", () => {
  const first = toggleBookmark([], "https://practice.example/lesson", "Lesson", { uuid: () => "bookmark-1", now: () => 1 });
  assert.deepEqual(first.bookmarks, [{
    id: "bookmark-1", title: "Lesson", url: "https://practice.example/lesson", createdAt: 1
  }]);
  assert.equal(first.saved, true);
  assert.equal(isBookmarked(first.bookmarks, "https://practice.example/lesson"), true);

  const second = toggleBookmark(first.bookmarks, "https://practice.example/lesson", "Lesson");
  assert.deepEqual(second.bookmarks, []);
  assert.equal(second.saved, false);
});

test("bookmarks reject credentialed or non-web URLs", () => {
  assert.throws(() => toggleBookmark([], "javascript:alert(1)", "Unsafe"), /HTTP or HTTPS/);
  assert.throws(() => toggleBookmark([], "https://user:pass@example.test/", "Unsafe"), /HTTP or HTTPS/);
});

let counter = 0;
const ids = { uuid: () => `b${++counter}`, now: () => 1000 };
const sample = () => [
  { id: "a", title: "Squelch", url: "https://fox.example/" },
  { id: "b", title: "Docs", url: "https://docs.example/", folder: "Work" },
  { id: "c", title: "API", url: "https://api.example/", folder: "Work/Reference" },
  { id: "d", title: "News", url: "https://news.example/", folder: "Other bookmarks" }
];

test("folders are paths; the bar shows loose bookmarks and top-level folders", () => {
  assert.equal(normalizeFolder("  Work / /Docs  "), "Work/Docs");
  assert.deepEqual(listFolders(sample()), ["Other bookmarks", "Work", "Work/Reference"]);
  assert.deepEqual(barEntries(sample()).map(entry => entry.title), ["Squelch", "Work", "Other bookmarks"]);
  const tree = folderTree(sample(), "Work");
  assert.deepEqual(tree.folders, [{ name: "Reference", path: "Work/Reference" }]);
  assert.deepEqual(tree.bookmarks.map(bookmark => bookmark.id), ["b"]);
  const root = folderTree(sample(), "");
  assert.deepEqual(root.folders.map(folder => folder.path), ["Work", "Other bookmarks"]);
  assert.deepEqual(root.bookmarks.map(bookmark => bookmark.id), ["a"]);
});

test("edits, moves, reorders, renames, and deletes folders", () => {
  let list = updateBookmark(sample(), "a", { title: "  Squelch home ", folder: "Personal" });
  assert.equal(list[0].title, "Squelch home");
  assert.equal(list[0].folder, "Personal");
  assert.throws(() => updateBookmark(list, "a", { url: "javascript:alert(1)" }), /HTTP or HTTPS/);
  list = moveBookmarks(list, ["a"], "");
  assert.equal(list[0].folder, undefined);
  list = reorderBookmark(list, "d", "a");
  assert.deepEqual(list.map(bookmark => bookmark.id), ["d", "a", "b", "c"]);
  list = renameFolder(list, "Work", "Job");
  assert.deepEqual(list.filter(bookmark => bookmark.folder?.startsWith("Job")).map(bookmark => bookmark.folder), ["Job", "Job/Reference"]);
  assert.deepEqual(deleteFolder(list, "Job").map(bookmark => bookmark.id), ["d", "a"]);
  assert.deepEqual(removeBookmarks(list, ["a", "d"]).map(bookmark => bookmark.id), ["b", "c"]);
  assert.throws(() => deleteFolder(list, ""), /bar/);
});

test("finds the same page saved twice despite www, slashes, and fragments", () => {
  const groups = findDuplicates([
    { id: "1", url: "https://www.example.com/page/" },
    { id: "2", url: "https://example.com/page#top" },
    { id: "3", url: "https://example.com/other" }
  ]);
  assert.deepEqual(groups.map(group => group.map(bookmark => bookmark.id)), [["1", "2"]]);
});

test("imports straight onto the bar when Squelch is empty, into a folder otherwise, skipping what exists", () => {
  const incoming = [
    { title: "Mail", url: "https://mail.example/" },
    { title: "Tools", url: "https://tools.example/", folder: "Dev" },
    { title: "Bad", url: "javascript:void 0" }
  ];
  const fresh = mergeBookmarks([], incoming, { folder: "Imported from Chrome", ...ids });
  assert.equal(fresh.added, 2);
  assert.equal(fresh.skipped, 1);
  assert.deepEqual(fresh.bookmarks.map(bookmark => bookmark.folder), [undefined, "Dev"]);

  const again = mergeBookmarks(fresh.bookmarks, [...incoming, { title: "New", url: "https://new.example/" }], { folder: "Imported from Chrome", ...ids });
  assert.equal(again.added, 1);
  assert.equal(again.bookmarks.at(-1).folder, "Imported from Chrome");
});

test("searches bookmarks by title, address and folder, titles first", async () => {
  const { bookmarkQuery, searchBookmarks } = await import("../bookmarks.mjs");
  const list = [
    { id: "1", url: "https://www.allrecipes.com/", title: "Allrecipes", folder: "Cooking" },
    { id: "2", url: "https://example.com/recipes/pasta", title: "Pasta night", folder: "" },
    { id: "3", url: "https://github.com/", title: "GitHub", folder: "Work" },
    { id: "4", url: "https://news.example/", title: "Recipes weekly", folder: "Reading" }
  ];
  assert.deepEqual(searchBookmarks(list, "recipes").map(item => item.id), ["4", "1", "2"]);
  assert.deepEqual(searchBookmarks(list, "cooking").map(item => item.id), ["1"]);
  assert.deepEqual(searchBookmarks(list, "work git").map(item => item.id), ["3"]);
  assert.deepEqual(searchBookmarks(list, "nothing here"), []);
  assert.equal(searchBookmarks(list, "", 2).length, 2, "no words: the newest bookmarks");
  assert.deepEqual(bookmarkQuery("@bookmarks pasta"), { only: true, query: "pasta" });
  assert.deepEqual(bookmarkQuery("* pasta"), { only: true, query: "pasta" });
  assert.deepEqual(bookmarkQuery("@bookmark"), { only: true, query: "" });
  assert.deepEqual(bookmarkQuery("pasta"), { only: false, query: "pasta" });
});
