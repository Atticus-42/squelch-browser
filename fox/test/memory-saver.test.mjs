import test from "node:test";
import assert from "node:assert/strict";
import { pickTabsToSleep, pickTabsToSleepInWindows, shouldStayAwake } from "../memory-saver.mjs";
import { createTabManager } from "../tabs.mjs";

const HOUR = 3_600_000;

test("sleeps only idle background web tabs, sparing active, split, pinned, audible, and kept sites", () => {
  const now = 10 * HOUR;
  const idle = now - 2 * HOUR;
  const tabs = [
    { id: "active", url: "https://a.example/", hiddenAt: idle },
    { id: "idle", url: "https://news.example/", hiddenAt: idle },
    { id: "recent", url: "https://b.example/", hiddenAt: now - 5 * 60_000 },
    { id: "pinned", url: "https://mail.example/", hiddenAt: idle, pinned: true },
    { id: "split", url: "https://c.example/", hiddenAt: idle },
    { id: "music", url: "https://music.example/", hiddenAt: idle },
    { id: "kept", url: "https://www.docs.example/", hiddenAt: idle },
    { id: "blank", url: "", hiddenAt: idle },
    { id: "asleep", url: "https://d.example/", hiddenAt: idle, sleeping: true },
    { id: "loading", url: "https://e.example/", hiddenAt: idle, loading: true }
  ];
  const picked = pickTabsToSleep({
    tabs, activeTabId: "active", split: { left: "active", right: "split" }, now, minutes: 60,
    neverSleep: ["docs.example"], isAudible: id => id === "music"
  });
  assert.deepEqual(picked, ["idle"]);
  assert.deepEqual(pickTabsToSleep({ tabs, activeTabId: "active", now, minutes: 5 }).includes("recent"), true);
  assert.deepEqual(pickTabsToSleep({ tabs, activeTabId: "active", now, minutes: 999 }).includes("recent"), false, "unknown timers fall back to an hour");
});

test("a sleeping tab gets a fresh view and wakes with its saved history", () => {
  const views = [];
  let clock = 0;
  const tabs = createTabManager({
    attachPageView() {},
    now: () => clock,
    createWebContentsView: options => {
      const view = {
        options,
        closed: false,
        restored: null,
        webContents: {
          loadURL() {}, focus() {}, on() {}, setWindowOpenHandler() {}, setZoomFactor() {},
          canGoBack: () => false, canGoForward: () => false,
          close() { view.closed = true; },
          navigationHistory: {
            getAllEntries: () => [{ url: "https://news.example/", title: "News" }, { url: "https://news.example/story", title: "Story", pageState: "c2Nyb2xs" }],
            getActiveIndex: () => 1,
            restore(value) { view.restored = value; return Promise.resolve(); }
          }
        }
      };
      views.push(view);
      return view;
    }
  });
  const background = tabs.createTab("https://news.example/story");
  const front = tabs.createTab("https://a.example/");
  clock = 5;
  assert.equal(tabs.sleepTab(front), false, "the active tab never sleeps");
  assert.equal(tabs.sleepTab(background), true);
  assert.equal(views[0].closed, true, "old page process closed");
  assert.equal(views.length, 2, "a sleeping tab keeps no view");
  assert.equal(tabs.getState().tabs[0].sleeping, true);
  assert.equal(tabs.sleepTab(background), false, "already asleep");

  tabs.activateTab(background);
  assert.equal(views[2].options.webPreferences.autoplayPolicy, "document-user-activation-required", "woken tabs do not autoplay");
  assert.equal(views[2].restored.index, 1);
  assert.equal(views[2].restored.entries[1].pageState, "c2Nyb2xs");
  assert.equal(tabs.getState().tabs[0].sleeping, false);
  assert.equal(tabs.getState().tabs.find(tab => tab.id === front).hiddenAt, 5);
});

test("a tab with unfinished typing or a picture-in-picture video stays awake", () => {
  assert.equal(shouldStayAwake({ safetyKnown: true, unsavedInput: true }), true, "a half-written post or editor draft");
  assert.equal(shouldStayAwake({ safetyKnown: true, pictureInPicture: true }), true, "a floating video");
  assert.equal(shouldStayAwake({ safetyKnown: true, unsavedInput: false, pictureInPicture: false }), false);
  assert.equal(shouldStayAwake({ safetyKnown: false }), false, "a page that didn't answer the check can still sleep");
  assert.equal(shouldStayAwake(null), false);
});

test("memory saver covers every window, each with its own active tab and split", () => {
  const now = 10 * HOUR;
  const idle = now - 2 * HOUR;
  const windows = [
    { id: "w1", activeTabId: "a1", split: { left: "a1", right: "s1" }, tabs: [
      { id: "a1", url: "https://a.example/", hiddenAt: idle },
      { id: "s1", url: "https://split.example/", hiddenAt: idle },
      { id: "old1", url: "https://old.example/", hiddenAt: idle }
    ] },
    { id: "w2", activeTabId: "a2", split: null, tabs: [
      // Another window's split means nothing here; only a window's own split protects its tabs.
      { id: "s1x", url: "https://other.example/", hiddenAt: idle },
      { id: "a2", url: "https://b.example/", hiddenAt: idle },
      { id: "old2", url: "https://old2.example/", hiddenAt: idle },
      { id: "music2", url: "https://music.example/", hiddenAt: idle }
    ] },
    { id: "w3", activeTabId: null, tabs: [{ id: "only", url: "https://c.example/", hiddenAt: now - 60_000 }] }
  ];
  const picked = pickTabsToSleepInWindows({ windows, now, minutes: 60, isAudible: id => id === "music2" });
  assert.deepEqual(picked, [
    { windowId: "w1", tabId: "old1" },
    { windowId: "w2", tabId: "s1x" },
    { windowId: "w2", tabId: "old2" }
  ]);
  assert.deepEqual(pickTabsToSleepInWindows({ windows: [], now, minutes: 60 }), []);
});
