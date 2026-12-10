import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRecentlyClosed, pickReopen, shouldRememberClosedWindow } from "../recently-closed.mjs";

const windowWith = (...urls) => ({ kind: "window", session: { tabs: urls.map(url => ({ url, title: url })), activeIndex: 0 } });

test("remembers closed windows and tabs, newest last, and survives a restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "squelch-closed-"));
  try {
    let clock = 1000;
    const filePath = join(dir, "recently-closed.json");
    const store = createRecentlyClosed({ filePath, now: () => clock++ });
    assert.equal(store.add(windowWith("https://a.example/", "https://b.example/")), true);
    assert.equal(store.add({ kind: "tab", url: "https://c.example/", title: "C" }), true);
    const again = createRecentlyClosed({ filePath });
    assert.equal(again.latest().url, "https://c.example/");
    assert.equal(again.take().kind, "tab");
    assert.deepEqual(again.take().session.tabs.map(tab => tab.url), ["https://a.example/", "https://b.example/"]);
    assert.equal(again.take(), null);
    assert.equal(createRecentlyClosed({ filePath }).latest(), null, "what was reopened is gone after a restart too");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only things that can be opened again are kept, and at most ten", () => {
  const store = createRecentlyClosed({ filePath: null });
  assert.equal(store.add(windowWith("file:///C:/notes.html")), false, "a window with no web pages");
  assert.equal(store.add({ kind: "tab", url: "javascript:alert(1)" }), false);
  assert.deepEqual(store.add(windowWith("file:///x.html", "https://keep.example/")) && store.latest().session.tabs.map(tab => tab.url), ["https://keep.example/"]);
  for (let i = 0; i < 15; i++) store.add({ kind: "tab", url: `https://site${i}.example/` });
  assert.equal(store.list().length, 10);
  assert.equal(store.latest().url, "https://site14.example/");
});

test("Ctrl+Shift+T brings back whichever was closed last", () => {
  assert.equal(pickReopen({ closedAt: 5 }, { closedAt: 9 }), "elsewhere");
  assert.equal(pickReopen({ closedAt: 9 }, { closedAt: 5 }), "here");
  assert.equal(pickReopen(null, { closedAt: 5 }), "elsewhere");
  assert.equal(pickReopen({ closedAt: 5 }, null), "here");
  assert.equal(pickReopen(null, null), null);
});

test("a closed normal window is remembered whenever another window, even a Private one, stays open", () => {
  assert.equal(shouldRememberClosedWindow({ otherWindowsOpen: true, restoreSession: true }), true);
  assert.equal(shouldRememberClosedWindow({ otherWindowsOpen: true, restoreSession: false }), true);
  // The last window quits: session restore brings it back, otherwise it is the only way back.
  assert.equal(shouldRememberClosedWindow({ otherWindowsOpen: false, restoreSession: true }), false);
  assert.equal(shouldRememberClosedWindow({ otherWindowsOpen: false, restoreSession: false }), true);
});

test("saves atomically: no temp files remain and a stale partial file is replaced whole", async () => {
  const { readdirSync, readFileSync, writeFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "squelch-closed-"));
  try {
    const filePath = join(dir, "recently-closed.json");
    writeFileSync(filePath, '[{"kind":"tab","clos'); // what a killed raw write used to leave behind
    const store = createRecentlyClosed({ filePath, now: () => 5 });
    assert.equal(store.latest(), null, "a truncated file loads as empty");
    store.add({ kind: "tab", url: "https://a.example/", title: "A" });
    assert.deepEqual(readdirSync(dir), ["recently-closed.json"]);
    assert.equal(JSON.parse(readFileSync(filePath, "utf8"))[0].url, "https://a.example/");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
