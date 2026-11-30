import test from "node:test";
import assert from "node:assert/strict";

import { addToReadingList, clearRead, cleanReadingList, markRead, removeFromReadingList, unread } from "../reading-list.mjs";

let n = 0;
const options = { now: () => 1000 + n, uuid: () => `id${++n}` };

test("adds pages to the top, and a re-added page becomes unread again", () => {
  let { list, added } = addToReadingList([], { url: "https://a.example/story", title: "Story A" }, options);
  assert.equal(added, true);
  ({ list } = addToReadingList(list, { url: "https://b.example/", title: "" }, options));
  assert.deepEqual(list.map(item => item.title), ["b.example", "Story A"]);
  list = markRead(list, list[1].id);
  assert.equal(unread(list).length, 1);
  const again = addToReadingList(list, { url: "https://a.example/story", title: "Story A" }, options);
  assert.equal(again.added, true);
  assert.deepEqual(again.list.map(item => [item.title, item.read]), [["Story A", false], ["b.example", false]]);
  assert.equal(addToReadingList(again.list, { url: "https://a.example/story" }, options).added, false, "already unread: not added twice");
  assert.equal(addToReadingList(list, { url: "javascript:alert(1)" }, options).added, false);
});

test("removes, clears read items, and ignores a tampered list", () => {
  const list = cleanReadingList([
    { id: "1", url: "https://a.example/", title: "A", read: true },
    { id: "2", url: "https://b.example/", title: "B" },
    { id: "3", url: "file:///C:/secret", title: "bad" },
    { id: "4", url: "https://b.example/", title: "duplicate" }
  ]);
  assert.deepEqual(list.map(item => item.id), ["1", "2"]);
  assert.deepEqual(clearRead(list).map(item => item.id), ["2"]);
  assert.deepEqual(removeFromReadingList(list, "2").map(item => item.id), ["1"]);
});
