import test from "node:test";
import assert from "node:assert/strict";
import { openTargetsFromArgv, taskbarTasks, wantsNewWindow, wantsPage, wantsPrivateWindow, wantsQuit } from "../open-args.mjs";

const EXE = "C:\\Profiles\\sam\\AppData\\Local\\Programs\\Squelch Browser\\Squelch Browser.exe";
const files = new Set(["C:\\docs\\page.html", "C:\\docs\\My Report.pdf", "C:\\work\\notes.htm", "C:\\work\\readme.txt", "C:\\work\\rel.html"]);
const options = { cwd: "C:\\work", exists: path => files.has(path) };
const urls = argv => openTargetsFromArgv(argv, options).map(item => item.url);

test("a launch with no arguments opens nothing", () => {
  assert.deepEqual(openTargetsFromArgv([EXE], options), []);
  assert.deepEqual(openTargetsFromArgv(undefined, options), []);
});

test("opens web addresses given as plain arguments", () => {
  assert.deepEqual(openTargetsFromArgv([EXE, "https://example.com/a?b=1"], options), [{ kind: "web", url: "https://example.com/a?b=1" }]);
  assert.deepEqual(urls([EXE, "http://localhost:4173", "https://example.org"]), ["http://localhost:4173/", "https://example.org/"]);
});

test("Chrome's --single-argument takes the next argument, even one that looks like a switch", () => {
  assert.deepEqual(urls([EXE, "--single-argument", "https://example.com/"]), ["https://example.com/"]);
  assert.deepEqual(urls([EXE, "--single-argument", "C:\\docs\\page.html"]), ["file:///C:/docs/page.html"]);
  assert.deepEqual(urls([EXE, "--single-argument", "--evil"]), []);
  assert.deepEqual(urls([EXE, "--single-argument"]), []);
});

test("skips Chromium and Electron switches, with or without values", () => {
  assert.deepEqual(urls([EXE, "--no-sandbox", "--user-data-dir=C:\\x", "--remote-debugging-port=9222", "-h", "https://example.com/"]), ["https://example.com/"]);
  assert.deepEqual(urls([EXE, "--flag=https://not-opened.example/"]), []);
});

test("opens existing local files with registered extensions as file addresses", () => {
  assert.deepEqual(openTargetsFromArgv([EXE, "C:\\docs\\My Report.pdf"], options), [{ kind: "file", url: "file:///C:/docs/My%20Report.pdf" }]);
  assert.deepEqual(urls([EXE, "C:\\docs\\PAGE.HTML"]), []);
  assert.deepEqual(urls([EXE, "C:\\work\\notes.htm"]), ["file:///C:/work/notes.htm"]);
});

test("resolves relative file paths against the working directory", () => {
  assert.deepEqual(urls([EXE, "rel.html"]), ["file:///C:/work/rel.html"]);
});

test("ignores missing files, other extensions, other schemes and the program's own script", () => {
  assert.deepEqual(urls([EXE, "C:\\docs\\missing.html", "C:\\work\\readme.txt", "C:\\work\\run.exe"]), []);
  for (const bad of ["javascript:alert(1)", "file:///C:/docs/page.html", "data:text/html,hi", "ms-settings:defaultapps", "ftp://example.com/a.html", "https://user:pass@example.com/"]) {
    assert.deepEqual(urls([EXE, bad]), [], bad);
  }
  assert.deepEqual(urls(["electron.exe", "C:\\app\\fox\\main.mjs", "."]), []);
});

test("drops repeats and caps how many items one launch can open", () => {
  assert.deepEqual(urls([EXE, "https://example.com/", "https://example.com/"]), ["https://example.com/"]);
  const many = Array.from({ length: 50 }, (_, index) => `https://example.com/${index}`);
  assert.equal(openTargetsFromArgv([EXE, ...many], options).length, 20);
});

test("the taskbar menu offers a new window and a new private window", () => {
  const tasks = taskbarTasks(EXE);
  assert.deepEqual(tasks.map(task => [task.title, task.arguments]), [["New window", "--new-window"], ["New private window", "--private"], ["Downloads", "--downloads"], ["History", "--history"]]);
  for (const task of tasks) assert.equal(task.program, EXE);
});

test("private and new-window switches are recognised, but not as addresses to open", () => {
  assert.equal(wantsPrivateWindow([EXE, "--private"]), true);
  assert.equal(wantsPrivateWindow([EXE, "--incognito", "https://example.com"]), true);
  assert.equal(wantsPrivateWindow([EXE, "--InPrivate"]), true);
  assert.equal(wantsPrivateWindow([EXE, "https://example.com"]), false);
  assert.equal(wantsPrivateWindow(["--private"]), false);
  assert.equal(wantsNewWindow([EXE, "--new-window"]), true);
  assert.equal(wantsNewWindow([EXE]), false);
  assert.equal(wantsPage([EXE, "--downloads"]), "downloads");
  assert.equal(wantsPage([EXE, "--history"]), "history");
  assert.equal(wantsPage([EXE]), null);
  assert.deepEqual(urls([EXE, "--private", "https://example.com/"]), ["https://example.com/"]);
});

test("--quit is recognised as a switch, not a page to open", () => {
  assert.equal(wantsQuit([EXE, "--quit"]), true);
  assert.equal(wantsQuit([EXE, "--QUIT"]), true);
  assert.equal(wantsQuit([EXE]), false);
  assert.equal(wantsQuit([EXE, "https://example.com/quit"]), false);
  assert.equal(wantsQuit(undefined), false);
  assert.deepEqual(openTargetsFromArgv([EXE, "--quit"], options), []);
});
