import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as decisions from "../popup-blocker.mjs";
import { siteOf } from "../content-blocker.mjs";
import { evaluatePopupRules } from "../popup-rules.mjs";

// Exercise the real wiring with Electron IPC/webContents replaced at the boundary.
const source = readFileSync(new URL("../features/popup-ui.mjs", import.meta.url), "utf8")
  .replace(/^import .+;\r?$/gmu, "").replace(/^export /gmu, "");
function fixture(t) {
  const ipcMain = new EventEmitter();
  ipcMain.handle = () => {};
  const settings = { prefs: {}, popupAllowlist: [], blockerAllowlist: [] };
  const counts = [];
  const ctx = { popupSettings: () => settings, publishBrowserState() {}, popupAdHost: () => false };
  const api = vm.runInNewContext(`(() => { ${source}\nreturn { registerPopupBlocker, windowOpenGate, popupNoticeFor, hadRecentClick, watchTabNavigations }; })()`, {
    ...decisions, siteOf, evaluatePopupRules, ipcMain, ctx,
    recordShieldEvent: (...args) => counts.push(args), shieldPage: () => ({ document: 1 }),
    URL, setTimeout, clearTimeout,
  });
  api.registerPopupBlocker();
  const opener = Object.assign(new EventEmitter(), { id: 1, getURL: () => "https://www.streamex.hn/", isDestroyed: () => false });
  const popup = Object.assign(new EventEmitter(), { id: 2, isDestroyed: () => false });
  let active = "popup";
  const closed = [];
  const win = { tabManager: {
    getState: () => ({ activeTabId: active, tabs: [{ id: "opener" }, { id: "popup" }] }),
    activateTab: id => { active = id; }, closeTab: (id, options) => closed.push({ id, options }),
  } };
  const open = (label = "Sign in", frameUrl = opener.getURL()) => {
    ipcMain.emit("fox:page-tools:click", { sender: opener, senderFrame: { url: frameUrl } }, { type: "button", label });
    return api.windowOpenGate(win)({ tabId: "opener", contents: opener, url: "about:blank", blank: true });
  };
  t.after(() => popup.emit("destroyed"));
  return { api, ctx, settings, counts, popup, closed, open, active: () => active, ipcMain, opener, win };
}

test("a watched blank closes at the unlisted redirector and reports the block on the opener", t => {
  const f = fixture(t);
  const gate = f.open();
  assert.equal(gate.action, "blank");
  gate.opened("popup", f.popup);
  f.popup.emit("did-start-navigation", {}, "https://www.streamex.hn/bridge", false, true);
  f.popup.emit("will-redirect", {}, "https://ck.dequeenfoiter.cyou/cx/AbCdEf0123456789_abCdEf0123456789", false, true);
  assert.equal(f.closed.length, 1);
  assert.equal(f.closed[0].id, "popup");
  assert.equal(f.closed[0].options.remember, false);
  assert.equal(f.active(), "opener");
  assert.equal(f.counts.length, 1);
  assert.equal(f.counts[0][0], 1);
  assert.equal(f.api.popupNoticeFor("opener", 1).host, "ck.dequeenfoiter.cyou");
  assert.equal(f.api.popupNoticeFor("opener", 1).canOpen, true);
});

for (const override of ["popupAllowlist", "blockerAllowlist", "disabled"]) {
  test(`an active watcher respects a later ${override} change even for a listed ad`, t => {
    const f = fixture(t);
    f.open().opened("popup", f.popup);
    if (override === "disabled") f.settings.prefs.popupBlocker = false;
    else f.settings[override].push("streamex.hn");
    // The host-list fast path must not bypass the user's changed setting.
    f.ctx.popupAdHost = () => true;
    f.popup.emit("will-redirect", {}, "https://www.lazada.com.ph/?laz_trackid=123", false, true);
    assert.equal(f.closed.length, 0);
    assert.equal(f.counts.length, 0);
  });
}

test("a blocked pop-up from a click tells the page, so a click-catcher layer can stop catching clicks", t => {
  const f = fixture(t);
  const sent = [];
  f.opener.send = channel => sent.push(channel);
  f.ipcMain.emit("fox:page-tools:click", { sender: f.opener }, { type: "other", label: "" });
  const gate = f.api.windowOpenGate(f.win)({ tabId: "opener", contents: f.opener, url: "https://ads.example/pop", blank: false });
  assert.equal(gate.action, "deny");
  assert.deepEqual(sent, ["fox:page-tools:popup-blocked"]);
  assert.equal(f.api.hadRecentClick(f.opener.id), true);
  assert.equal(f.api.hadRecentClick(99), false);
  // A new page in the tab doesn't inherit the click made on the page before.
  f.opener.emit("did-navigate", {}, "https://other.example/");
  assert.equal(f.api.hadRecentClick(f.opener.id), false);
});

test("every tab is watched for a page sending itself to a listed ad host with no click", t => {
  const f = fixture(t);
  const tab = Object.assign(new EventEmitter(), { id: 7, getURL: () => "https://stream.example/watch", isDestroyed: () => false });
  f.api.watchTabNavigations(tab);
  f.ctx.tabIdOfContents = () => "tab7";
  f.ctx.popupAdHost = url => url.includes("ads.example");
  const navigate = url => { let prevented = false; tab.emit("will-navigate", { url, isMainFrame: true, isSameDocument: false, preventDefault: () => { prevented = true; } }); return prevented; };
  assert.equal(navigate("https://ads.example/landing"), true);
  assert.equal(f.counts.length, 1);
  assert.equal(navigate("https://news.example/story"), false, "an unlisted site is left alone");
  f.settings.prefs.contentBlocking = false;
  assert.equal(navigate("https://ads.example/landing"), false, "with content blocking off the list doesn't count");
});

test("a same-site pop-up that the server redirects to a listed ad host is closed before the ad loads", t => {
  const f = fixture(t);
  f.ctx.redirectAdHost = url => url.includes("ads.example");
  const start = "https://www.streamex.hn/go/xyz";
  const openGo = () => {
    f.ipcMain.emit("fox:page-tools:click", { sender: f.opener }, { type: "button", label: "Play" });
    const gate = f.api.windowOpenGate(f.win)({ tabId: "opener", contents: f.opener, url: start, blank: false });
    assert.equal(gate.action, "open");
    gate.opened("popup", f.popup);
    f.popup.emit("did-start-navigation", { url: start, isMainFrame: true, isSameDocument: false });
  };
  const redirect = (url, isMainFrame = true) => { let prevented = false; f.popup.emit("will-redirect", { url, isMainFrame, isSameDocument: false, preventDefault: () => { prevented = true; } }); return prevented; };
  openGo();
  assert.equal(redirect("https://ads.example/frame", false), false, "a frame's redirect is not the page's");
  assert.equal(redirect("https://hop.example/1"), false);
  assert.equal(redirect("https://ads.example/land"), true, "also after an unlisted hop");
  assert.deepEqual(f.closed.map(item => item.id), ["popup"]);
  assert.equal(f.active(), "opener");
  assert.equal(f.api.popupNoticeFor("opener", 1).host, "ads.example");
  // Once the page has arrived, or another address is opened there, redirects are the user's own business.
  openGo();
  f.popup.emit("did-navigate", {}, "https://real.example/");
  assert.equal(redirect("https://ads.example/land"), false);
  openGo();
  f.popup.emit("did-start-navigation", { url: "https://typed.example/", isMainFrame: true, isSameDocument: false });
  assert.equal(redirect("https://ads.example/land"), false);
  assert.equal(f.closed.length, 1);
});

test("a same-site navigation of the page's own tab that the server redirects to an ad is cancelled", t => {
  const f = fixture(t);
  f.ctx.redirectAdHost = url => url.includes("ads.example");
  f.ctx.tabIdOfContents = () => "tab7";
  const tab = Object.assign(new EventEmitter(), { id: 7, getURL: () => "https://stream.example/watch", isDestroyed: () => false });
  f.api.watchTabNavigations(tab);
  const emit = (name, url) => { let prevented = false; tab.emit(name, { url, isMainFrame: true, isSameDocument: false, preventDefault: () => { prevented = true; } }); return prevented; };
  const go = url => { emit("did-start-navigation", url); return emit("will-navigate", url); };
  assert.equal(go("https://stream.example/go/xyz"), false);
  assert.equal(emit("will-redirect", "https://ads.example/land"), true);
  assert.equal(f.counts.length, 1);
  assert.equal(f.api.popupNoticeFor("tab7", 1).host, "ads.example");
  go("https://stream.example/go/xyz");
  assert.equal(emit("will-redirect", "https://shop.example/"), false);
  // A typed address has no will-navigate, and may redirect wherever it likes.
  emit("did-start-navigation", "https://short.example/a");
  assert.equal(emit("will-redirect", "https://ads.example/land"), false);
  f.settings.prefs.contentBlocking = false;
  go("https://stream.example/go/xyz");
  assert.equal(emit("will-redirect", "https://ads.example/land"), false, "with content blocking off the list doesn't count");
});
