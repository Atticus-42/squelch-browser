import test from "node:test";
import assert from "node:assert/strict";
import { buildJumpList } from "../jump-list.mjs";

const EXE = String.raw`C:\Programs\Squelch Browser\Squelch Browser.exe`;
const frequent = [
  { url: "https://www.youtube.com/", title: "YouTube" },
  { url: "https://mail.example.com/inbox", title: "" },
  { url: "file:///C:/notes.html", title: "Notes" },
  { url: "https://www.youtube.com/", title: "YouTube again" }
];
const closed = [{ url: "https://news.example.com/a?q=\"x\"", title: "A story" }];
const names = list => list.map(category => category.name ?? category.type);

test("lists Most visited, then Recently closed, then the two tasks", () => {
  const list = buildJumpList({ exe: EXE, frequent, closed });
  assert.deepEqual(names(list), ["Most visited", "Recently closed", "tasks"]);
  assert.deepEqual(list[0].items.map(item => item.title), ["YouTube", "mail.example.com"]);
  assert.deepEqual(list[2].items.map(item => [item.title, item.args]), [["New window", "--new-window"], ["New private window", "--private"], ["Downloads", "--downloads"], ["History", "--history"]]);
});

test("site entries hand the address to Squelch as one quoted argument", () => {
  const [, recent] = buildJumpList({ exe: EXE, frequent, closed });
  assert.equal(recent.items[0].args, "\"https://news.example.com/a?q=%22x%22\"");
  assert.equal(recent.items[0].program, EXE);
});

test("only web addresses are listed, once each, at most five", () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ url: `https://site${i}.example/`, title: `S${i}` }));
  const [top] = buildJumpList({ exe: EXE, frequent: [...frequent, ...many] });
  assert.equal(top.items.length, 5);
  assert.ok(top.items.every(item => item.description.startsWith("https://")));
});

test("each list can be switched off, and empty lists are left out", () => {
  assert.deepEqual(names(buildJumpList({ exe: EXE, frequent, closed, showFrequent: false })), ["Recently closed", "tasks"]);
  assert.deepEqual(names(buildJumpList({ exe: EXE, frequent, closed, showClosed: false })), ["Most visited", "tasks"]);
  assert.deepEqual(names(buildJumpList({ exe: EXE })), ["tasks"]);
});

test("entries the user removed from the menu stay out", () => {
  const removed = [{ args: "\"https://www.youtube.com/\"" }];
  const [top] = buildJumpList({ exe: EXE, frequent, removed });
  assert.deepEqual(top.items.map(item => item.title), ["mail.example.com"]);
});
