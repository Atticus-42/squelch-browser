import test from "node:test";
import assert from "node:assert/strict";
import { createTabManager, nearestZoom } from "../tabs.mjs";
import { sessionFromState } from "../session-store.mjs";

function fixture() {
  const attached = [];
  const tabs = createTabManager({
    attachPageView: view => { attached.push(view); },
    createWebContentsView: () => ({
      webContents: {
        url: "", loadURL(url) { this.url = url; }, canGoBack: () => true, canGoForward: () => true,
        goBack() {}, goForward() {}, reload() {}, on() {}, setWindowOpenHandler() {}
      },
      setBounds() {}
    }),
    onState() {}
  });
  return { tabs, attached };
}

test("promotes a live preview next to its source without loading or replacing its page", () => {
  const { tabs } = fixture();
  const source = tabs.createTab("https://source.example");
  tabs.createTab("https://other.example", { background: true });
  let loads = 0;
  const liveView = { webContents: {
    loadURL() { loads++; }, on() {}, setWindowOpenHandler() {},
    getURL: () => "https://preview.example/form", getTitle: () => "A form",
    navigationHistory: { canGoBack: () => true, canGoForward: () => false }
  } };
  const promoted = tabs.createTab("https://preview.example/form", { openerId: source, existingView: liveView });
  assert.equal(tabs.getActiveView(), liveView);
  assert.equal(loads, 0);
  assert.equal(tabs.getState().tabs[1].id, promoted);
  assert.equal(tabs.getState().tabs[1].title, "A form");
  assert.equal(tabs.getState().tabs[1].canGoBack, true);
});

test("creates, activates, navigates, and closes isolated tab views", () => {
  const { tabs, attached } = fixture();
  const first = tabs.createTab("https://one.example");
  const second = tabs.createTab("https://two.example");
  assert.equal(tabs.getState().tabs.length, 2);
  assert.equal(tabs.getState().activeTabId, second);
  tabs.activateTab(first);
  assert.equal(tabs.getState().activeTabId, first);
  assert.equal(tabs.navigate(first, "example.com/path"), true);
  assert.equal(tabs.getState().tabs[0].url, "https://example.com/path");
  tabs.closeTab(first);
  assert.equal(tabs.getState().tabs.length, 1);
  assert.equal(attached.at(-1), tabs.getActiveView());
});

test("rejects unsafe URLs and unknown tab IDs", () => {
  const { tabs } = fixture();
  assert.equal(tabs.navigate("missing", "javascript:alert(1)"), false);
  assert.equal(tabs.activateTab("missing"), false);
  assert.equal(tabs.navigate(tabs.createTab(), "file:///secret"), false);
});

test("cycles through tabs in either direction and focuses the newly active page", () => {
  const focused = [];
  const views = [];
  const tabs = createTabManager({
    attachPageView() {},
    createWebContentsView: () => {
      const view = {
        webContents: {
          focus() { focused.push(view); },
          loadURL() {}, on() {}, setWindowOpenHandler() {}
        }
      };
      views.push(view);
      return view;
    }
  });
  const first = tabs.createTab();
  const second = tabs.createTab();

  assert.equal(tabs.cycleTab(-1), true);
  assert.equal(tabs.getState().activeTabId, first);
  assert.equal(focused.at(-1), views[0]);
  assert.equal(tabs.cycleTab(1), true);
  assert.equal(tabs.getState().activeTabId, second);
  assert.equal(focused.at(-1), views[1]);
});

test("uses Electron navigationHistory for toolbar back and forward actions", () => {
  const calls = [];
  const tabs = createTabManager({
    attachPageView() {},
    createWebContentsView: () => ({
      webContents: {
        navigationHistory: {
          canGoBack: () => true,
          canGoForward: () => true,
          goBack: () => calls.push("back"),
          goForward: () => calls.push("forward")
        },
        reload() {}, loadURL() {}, on() {}, setWindowOpenHandler() {}
      }
    })
  });
  const id = tabs.createTab();

  assert.equal(tabs.goBack(id), true);
  assert.equal(tabs.goForward(id), true);
  assert.deepEqual(calls, ["back", "forward"]);
});

function eventFixture() {
  const listeners = new Map();
  const loaded = [];
  const tabs = createTabManager({
    attachPageView() {},
    newTabPage: () => "file:///fox/ui/newtab.html",
    createWebContentsView: () => {
      const own = new Map();
      listeners.set(listeners.size, own);
      return {
        webContents: {
          loadURL(url) { loaded.push(url); }, canGoBack: () => false, canGoForward: () => false,
          on(name, handler) { own.set(name, handler); }, setWindowOpenHandler() {}, close() {}
        },
        setBounds() {}
      };
    },
    onState() {}
  });
  return { tabs, listeners, loaded };
}

test("opens the local new-tab page without exposing its file URL as the tab address", () => {
  const { tabs, loaded } = eventFixture();
  tabs.createTab();
  assert.deepEqual(loaded, ["file:///fox/ui/newtab.html"]);
  assert.equal(tabs.getState().tabs[0].url, "");
});

test("tracks favicons and loading, accepting only web or image-data icons", () => {
  const { tabs, listeners } = eventFixture();
  tabs.createTab("https://one.example");
  const on = listeners.get(0);
  on.get("did-start-loading")();
  assert.equal(tabs.getState().tabs[0].loading, true);
  on.get("did-stop-loading")();
  on.get("page-favicon-updated")({}, ["javascript:alert(1)", "https://one.example/favicon.ico"]);
  assert.deepEqual([tabs.getState().tabs[0].loading, tabs.getState().tabs[0].favicon], [false, "https://one.example/favicon.ico"]);
  on.get("page-favicon-updated")({}, ["file:///c:/x.ico"]);
  assert.equal(tabs.getState().tabs[0].favicon, "");
});

test("reopens closed tabs newest first and jumps to tabs by position", () => {
  const { tabs } = eventFixture();
  const first = tabs.createTab("https://one.example");
  const second = tabs.createTab("https://two.example");
  tabs.createTab("https://three.example");
  tabs.activateIndex(0);
  assert.equal(tabs.getState().activeTabId, first);
  tabs.activateIndex(-1);
  assert.equal(tabs.getState().tabs.at(-1).url, "https://three.example/");
  tabs.closeTab(first);
  tabs.closeTab(second);
  tabs.reopenClosedTab();
  assert.equal(tabs.getState().tabs.at(-1).url, "https://two.example/");
  tabs.reopenClosedTab();
  assert.equal(tabs.getState().tabs.at(-1).url, "https://one.example/");
  assert.equal(tabs.reopenClosedTab(), null);
});

test("lists recently closed tabs and reopens any one of them", () => {
  const { tabs } = eventFixture();
  const first = tabs.createTab("https://one.example");
  const second = tabs.createTab("https://two.example");
  tabs.createTab("https://three.example");
  tabs.closeTab(first);
  tabs.closeTab(second);
  assert.deepEqual(tabs.listClosedTabs().map(tab => [tab.index, tab.url]), [[0, "https://two.example/"], [1, "https://one.example/"]]);
  tabs.reopenClosedAt(1);
  assert.equal(tabs.getState().tabs.at(-1).url, "https://one.example/");
  assert.deepEqual(tabs.listClosedTabs().map(tab => tab.url), ["https://two.example/"]);
  tabs.forgetClosedTabs(tab => tab.url === "https://other.example/");
  assert.equal(tabs.listClosedTabs().length, 1, "only what is asked for is forgotten");
  tabs.forgetClosedTabs(tab => tab.url === "https://two.example/");
  assert.deepEqual(tabs.listClosedTabs(), [], "clearing history forgets closed tabs too");
  assert.equal(tabs.reopenClosedAt(5), null);
});

function openerFixture(extra = {}) {
  const views = [];
  const tabs = createTabManager({
    ...extra,
    attachPageView() {},
    createWebContentsView: () => {
      const view = {
        handlers: new Map(),
        webContents: {
          zoom: 1,
          loadURL() {}, focus() {}, close() {}, canGoBack: () => false, canGoForward: () => false,
          setZoomFactor(value) { this.zoom = value; },
          on(name, handler) { view.handlers.set(name, handler); },
          setWindowOpenHandler(handler) { view.openHandler = handler; }
        }
      };
      views.push(view);
      return view;
    }
  });
  return { tabs, views };
}

test("opens page links as tabs beside their opener and never as windows", () => {
  const { tabs, views } = openerFixture();
  const first = tabs.createTab("https://one.example");
  tabs.createTab("https://end.example");
  tabs.activateTab(first);

  assert.deepEqual(views[0].openHandler({ url: "https://a.example/", disposition: "foreground-tab" }), { action: "deny" });
  assert.deepEqual(views[0].openHandler({ url: "https://b.example/", disposition: "background-tab" }), { action: "deny" });
  views[0].openHandler({ url: "javascript:alert(1)", disposition: "foreground-tab" });
  views[0].openHandler({ url: "file:///c:/secret.txt", disposition: "new-window" });

  const urls = tabs.getState().tabs.map(tab => tab.url);
  assert.deepEqual(urls, ["https://one.example/", "https://a.example/", "https://b.example/", "https://end.example/"]);
  assert.equal(tabs.getState().tabs.find(tab => tab.id === tabs.getState().activeTabId).url, "https://a.example/");
});

test("a file on this computer shows in the address bar but is never the tab's web address", () => {
  const { tabs, views } = openerFixture({ localAddress: url => (url.includes("/app/") ? null : url) });
  tabs.createTab("https://a.example");
  views[0].handlers.get("did-navigate")({}, "file:///C:/docs/My%20Report.pdf");
  let tab = tabs.getState().tabs[0];
  assert.equal(tab.url, "");
  assert.equal(tab.localUrl, "file:///C:/docs/My%20Report.pdf");
  views[0].handlers.get("did-navigate")({}, "file:///C:/app/ui/newtab.html");
  assert.equal(tabs.getState().tabs[0].localUrl, "", "Squelch's own pages are not shown as files");
  views[0].handlers.get("did-navigate")({}, "https://b.example/");
  tab = tabs.getState().tabs[0];
  assert.deepEqual([tab.url, tab.localUrl], ["https://b.example/", ""]);
});

test("closing the active tab activates its right neighbour, or the left one at the end", () => {
  const { tabs } = openerFixture();
  const [a, b, c] = ["https://a.example", "https://b.example", "https://c.example"].map(url => tabs.createTab(url));
  tabs.activateTab(b);
  tabs.closeTab(b);
  assert.equal(tabs.getState().activeTabId, c);
  tabs.closeTab(c);
  assert.equal(tabs.getState().activeTabId, a);
});

test("zooms per tab in Chrome's steps and keeps zoom after navigation", () => {
  const { tabs, views } = openerFixture();
  const id = tabs.createTab("https://a.example");
  assert.equal(tabs.zoomTab(id, 1), 1.1);
  assert.equal(tabs.zoomTab(id, 1), 1.25);
  assert.equal(tabs.zoomTab(id, -1), 1.1);
  views[0].handlers.get("zoom-changed")({}, "out");
  assert.equal(tabs.getState().tabs[0].zoom, 1);
  assert.equal(tabs.zoomTab(id, -1), 0.9);
  views[0].webContents.zoom = 1;
  views[0].handlers.get("did-navigate")({}, "https://a.example/next");
  assert.equal(views[0].webContents.zoom, 0.9);
  assert.equal(tabs.zoomTab(id, 0), 1);
  assert.equal(tabs.zoomTab("missing", 1), null);
});

test("restored background tabs keep their address and title but load only when first shown", () => {
  const loaded = [];
  const tabs = createTabManager({
    attachPageView() {},
    createWebContentsView: () => ({
      webContents: {
        loadURL(url) { loaded.push(url); }, focus() {}, on() {}, setWindowOpenHandler() {}, setZoomFactor() {},
        canGoBack: () => false, canGoForward: () => false
      }
    })
  });
  const first = tabs.createTab("https://one.example");
  const lazy = tabs.createTab("https://two.example/page", { background: true, lazy: true, title: "Two", zoom: 1.25 });
  assert.deepEqual(loaded, ["https://one.example/"]);
  const restored = tabs.getState().tabs.find(tab => tab.id === lazy);
  assert.deepEqual([restored.url, restored.title, restored.zoom], ["https://two.example/page", "Two", 1.25]);
  assert.equal(tabs.getState().activeTabId, first);
  tabs.activateTab(lazy);
  tabs.activateTab(first);
  tabs.activateTab(lazy);
  assert.deepEqual(loaded, ["https://one.example/", "https://two.example/page"]);
});

test("pinned tabs stay first, and dragging keeps each tab in its own group", () => {
  const { tabs } = openerFixture();
  const [a, b, c, d] = ["https://a.example", "https://b.example", "https://c.example", "https://d.example"].map(url => tabs.createTab(url));
  const ids = () => tabs.getState().tabs.map(tab => tab.id);

  assert.equal(tabs.pinTab(c, true), true);
  assert.deepEqual(ids(), [c, a, b, d]);
  tabs.pinTab(d, true);
  assert.deepEqual(ids(), [c, d, a, b]);
  assert.equal(tabs.getState().tabs[1].pinned, true);

  tabs.moveTab(a, 0);
  assert.deepEqual(ids(), [c, d, a, b], "an unpinned tab cannot move among pinned tabs");
  tabs.moveTab(b, 2);
  assert.deepEqual(ids(), [c, d, b, a]);
  tabs.moveTab(c, 9);
  assert.deepEqual(ids(), [d, c, b, a], "a pinned tab stays within the pinned group");

  tabs.pinTab(d, false);
  assert.deepEqual(ids(), [c, d, b, a]);
  tabs.activateTab(c);
  const link = tabs.createTab("https://link.example");
  assert.equal(ids().indexOf(link) >= 1, true);
  const restoredPin = tabs.createTab("https://pin.example", { pinned: true, background: true, lazy: true });
  assert.equal(ids()[1], restoredPin);
});

test("workspaces keep separate tabs, sessions, and last-active tabs", () => {
  const partitions = [];
  const tabs = createTabManager({
    attachPageView() {},
    partitionFor: workspaceId => (workspaceId === "default" ? undefined : `persist:fox-ws-${workspaceId}`),
    createWebContentsView: options => {
      partitions.push(options.webPreferences.partition ?? "default");
      return { webContents: { loadURL() {}, focus() {}, close() {}, on() {}, setWindowOpenHandler() {}, setZoomFactor() {}, canGoBack: () => false, canGoForward: () => false } };
    }
  });
  const home1 = tabs.createTab("https://home.example/1");
  const home2 = tabs.createTab("https://home.example/2");
  tabs.activateTab(home1);

  assert.equal(tabs.switchWorkspace("work"), true);
  assert.equal(tabs.getState().activeWorkspace, "work");
  const workBlank = tabs.getState().activeTabId;
  assert.equal(tabs.getState().tabs.find(tab => tab.id === workBlank).workspaceId, "work", "empty workspace gets a new tab");
  const work = tabs.createTab("https://work.example/");
  assert.deepEqual(partitions, ["default", "default", "persist:fox-ws-work", "persist:fox-ws-work"]);

  tabs.cycleTab(1);
  assert.equal(tabs.getState().activeTabId, workBlank, "cycling stays inside the workspace");
  tabs.activateIndex(-1);
  assert.equal(tabs.getState().activeTabId, work);

  tabs.switchWorkspace("default");
  assert.equal(tabs.getState().activeTabId, home1, "returns to the workspace's last active tab");
  tabs.activateTab(work);
  assert.equal(tabs.getState().activeWorkspace, "work", "activating a tab shows its workspace");

  tabs.closeTab(work);
  tabs.closeTab(workBlank);
  const replacement = tabs.getState().activeTabId;
  assert.equal(tabs.getState().tabs.find(tab => tab.id === replacement).workspaceId, "work");
  assert.equal(tabs.getState().tabs.filter(tab => tab.workspaceId === "default").length, 2);
  assert.ok(home2);
});

test("groups tabs together, keeps them side by side, and follows drags in and out", () => {
  const { tabs } = eventFixture();
  const [a, b, c, d] = ["a", "b", "c", "d"].map(name => tabs.createTab(`https://${name}.example`));
  const urls = () => tabs.getState().tabs.map(tab => tab.url[8]);
  const groupOf = id => tabs.getState().tabs.find(tab => tab.id === id).groupId;

  const group = tabs.groupTabs([a, c], { name: "Research" });
  assert.deepEqual(urls(), ["a", "c", "b", "d"], "grouped tabs gather next to the first one");
  assert.deepEqual(tabs.getState().groups.map(item => [item.name, item.color, item.collapsed]), [["Research", "grey", false]]);

  const child = tabs.createTab("https://e.example", { openerId: c, background: true });
  assert.equal(groupOf(child), group, "links opened from a grouped tab join its group");
  assert.deepEqual(urls(), ["a", "c", "e", "b", "d"]);

  tabs.moveTab(d, 1);
  assert.equal(groupOf(d), group, "dropped between two grouped tabs joins the group");
  tabs.moveTab(d, 5);
  assert.equal(groupOf(d), null, "dragged away from its group leaves it");

  tabs.moveGroup(group, 2);
  assert.deepEqual(urls(), ["b", "d", "a", "c", "e"]);

  tabs.ungroupTabs([a]);
  assert.equal(groupOf(a), null);
  assert.deepEqual(urls(), ["b", "d", "c", "e", "a"], "a tab leaving steps out to the right of the group");

  tabs.pinTab(c, true);
  assert.equal(groupOf(c), null, "pinned tabs can't be grouped");
  assert.equal(tabs.closeGroup(group), 1);
  assert.deepEqual(tabs.getState().groups, [], "an empty group disappears");
});

test("collapsing the group you're in moves you to a tab outside it", () => {
  const { tabs } = eventFixture();
  const a = tabs.createTab("https://a.example");
  const b = tabs.createTab("https://b.example");
  const group = tabs.groupTabs([b], { color: "blue" });
  tabs.activateTab(b);
  assert.equal(tabs.updateGroup(group, { collapsed: true, name: "Later" }), true);
  assert.equal(tabs.getState().activeTabId, a);
  assert.deepEqual(tabs.getState().groups.map(item => [item.name, item.color, item.collapsed]), [["Later", "blue", true]]);
  tabs.closeTab(a);
  assert.equal(tabs.getState().groups[0].collapsed, false, "landing in a collapsed group opens it");
  assert.equal(tabs.updateGroup(group, { collapsed: true }), false, "nothing outside the group to move to");
});

test("private tabs leave no closed-tab trail and closing the last one returns to normal tabs", () => {
  const { tabs } = eventFixture();
  const normal = tabs.createTab("https://normal.example");
  tabs.switchWorkspace("private");
  const secret = tabs.getState().activeTabId;
  tabs.navigate(secret, "https://secret.example");
  assert.equal(tabs.getActiveWorkspace(), "private");
  tabs.closeTab(secret);
  assert.equal(tabs.getActiveWorkspace(), "default");
  assert.equal(tabs.getState().activeTabId, normal);
  assert.deepEqual(tabs.listClosedTabs(), [], "nothing to reopen from private browsing");
});

test("a tab can be recreated with its back/forward history, and closed without a reopen entry", () => {
  const { tabs } = eventFixture();
  tabs.createTab("https://keep.example");
  const moved = tabs.createTab(undefined, { history: { entries: [{ url: "https://a.example/", title: "A" }, { url: "https://b.example/", title: "B" }, { url: "javascript:bad" }], index: 1 } });
  const tab = tabs.getState().tabs.find(item => item.id === moved);
  assert.equal(tab.url, "https://b.example/");
  assert.equal(tab.title, "B");
  tabs.closeTab(moved, { remember: false });
  assert.deepEqual(tabs.listClosedTabs(), []);
});

test("new tabs start at the default zoom and Ctrl+0 returns to it", () => {
  let chosen = 0.8;
  const { tabs } = openerFixture({ defaultZoom: () => chosen });
  const id = tabs.createTab("https://a.example");
  assert.equal(tabs.getState().tabs[0].zoom, 0.8);
  assert.equal(tabs.zoomTab(id, 1), 0.9);
  assert.equal(tabs.zoomTab(id, 0), 0.8);
  chosen = 1;
  assert.equal(tabs.zoomTab(id, 0), 1);
  assert.equal(tabs.getState().tabs[tabs.getState().tabs.length - 1].zoom, 1);
  chosen = 1.25;
  tabs.createTab("https://b.example");
  tabs.createTab("https://c.example", { zoom: 2 });
  assert.deepEqual(tabs.getState().tabs.slice(1).map(tab => tab.zoom), [1.25, 2]);
});

test("nearestZoom picks the closest step", () => {
  assert.equal(nearestZoom(0.8), 0.8);
  assert.equal(nearestZoom(0.82), 0.8);
  assert.equal(nearestZoom(0.6), 0.67);
  assert.equal(nearestZoom(100), 5);
  assert.equal(nearestZoom("nope"), 1);
});

test("a tab whose page is gone never breaks the tab list, and gets a fresh page when shown", () => {
  const { tabs, attached } = fixture();
  const lost = tabs.createTab("https://lost.example");
  tabs.createTab("https://other.example");
  // The page was closed elsewhere: Electron then hands back no webContents for the view.
  const view = tabs.getTabViews().find(item => item.id === lost).view;
  delete view.webContents;
  const listed = tabs.getState().tabs.find(tab => tab.id === lost);
  assert.equal(listed.canGoBack, false);
  assert.equal(listed.canGoForward, false);
  assert.equal(tabs.sleepTab(lost), false);
  tabs.activateTab(lost);
  const fresh = tabs.getTabViews().find(item => item.id === lost).view;
  assert.notEqual(fresh, view);
  assert.equal(attached.at(-1), fresh);
  assert.equal(fresh.webContents.url, "https://lost.example/");
});

// A manager whose pages record history restores and closes, so view-less tabs can be checked.
function historyFixture() {
  const log = { built: 0, closed: 0, restored: [], loaded: [] };
  let live = [];
  const tabs = createTabManager({
    attachPageView() {},
    createWebContentsView: () => {
      log.built++;
      const contents = {
        on() {}, setWindowOpenHandler() {}, focus() {}, setZoomFactor() {}, setAudioMuted() {}, isDestroyed: () => contents.gone,
        loadURL(url) { log.loaded.push(url); }, close() { log.closed++; contents.gone = true; },
        navigationHistory: {
          restore(value) { log.restored.push(value); },
          getAllEntries: () => contents.entries ?? [{ url: "https://live.example/", title: "Live" }],
          getActiveIndex: () => 0, canGoBack: () => false, canGoForward: () => false
        }
      };
      const view = { webContents: contents, setBounds() {} };
      live.push(view);
      return view;
    },
    onState() {}
  });
  return { tabs, log };
}

test("session history survives a lazy restore and another save before activation", () => {
  const { tabs, log } = historyFixture();
  const history = { entries: [{ url: "https://a.example/", title: "A" }, { url: "https://b.example/", title: "B" }], index: 1 };
  const first = tabs.createTab("https://first.example/");
  const id = tabs.createTab("https://b.example/", { lazy: true, background: true, history });
  assert.equal(tabs.getActiveView()?.webContents.navigationHistory != null, true);
  assert.equal(tabs.getState().activeTabId, first);
  assert.deepEqual(tabs.getSessionHistory(id), history);
  assert.equal(log.built, 1, "the lazy tab has no view yet");
  tabs.activateTab(id);
  assert.equal(log.built, 2);
  assert.deepEqual(log.restored, [history]);
  assert.deepEqual(tabs.getSessionHistory(id), { entries: [{ url: "https://live.example/", title: "Live" }], index: 0 });
  const privateId = tabs.createTab("https://secret.example/", { workspaceId: "private", history });
  assert.equal(tabs.getSessionHistory(privateId), null);
});

// The address-bar spoof: a page opens a window, sends it to a trusted site, then back to about:blank
// (which the opener can write into). The tab must stop showing the trusted address and padlock.
test("the tab's address never outlives the page it named", () => {
  const ownPage = url => url.startsWith("file:///C:/app/");
  const { tabs, views } = openerFixture({ ownPage, localAddress: url => (url.startsWith("file:") && !ownPage(url) ? url : null), newTabPage: () => "file:///C:/app/ui/newtab.html#%5B%5D" });
  tabs.createTab("https://evil.example");
  const navigate = url => views[0].handlers.get("did-navigate")({}, url);
  const state = () => tabs.getState().tabs[0];
  navigate("https://accounts.example/login");
  assert.equal(state().url, "https://accounts.example/login");
  for (const url of ["about:blank", "data:text/html,<h1>Sign in</h1>", "blob:https://evil.example/1234", "chrome-error://chromewebdata/"]) {
    navigate("https://accounts.example/login");
    navigate(url);
    assert.equal(state().url, "", `${url} must not keep the trusted address`);
    assert.equal(state().localUrl, "");
  }
  // In-page moves of a blank page don't bring an old address back either.
  navigate("https://accounts.example/login");
  views[0].handlers.get("did-navigate-in-page")({}, "about:blank#top", true);
  assert.equal(state().url, "");
  // Squelch's own pages that stand for the address (error page, reader, PDF viewer) keep it...
  navigate("https://down.example/");
  navigate("file:///C:/app/ui/error.html#token");
  assert.equal(state().url, "https://down.example/");
  views[0].handlers.get("did-navigate-in-page")({}, "file:///C:/app/ui/error.html#other", true);
  assert.equal(state().url, "https://down.example/");
  // ...but the new tab page has no address.
  navigate("file:///C:/app/ui/newtab.html#%5B%5D");
  assert.equal(state().url, "");
});

test("a page cannot send its tab to data:, other sites' blobs, browser pages or files", () => {
  const { tabs, views } = openerFixture();
  tabs.createTab("https://bank.example");
  views[0].webContents.getURL = () => "https://bank.example/";
  const attempt = (url, extra = {}) => {
    let blocked = false;
    views[0].handlers.get("will-navigate")({ url, isMainFrame: true, preventDefault() { blocked = true; }, ...extra }, url);
    return blocked;
  };
  assert.equal(attempt("https://next.example/"), false);
  assert.equal(attempt("about:blank"), false);
  assert.equal(attempt("blob:https://bank.example/1"), false);
  assert.equal(attempt("blob:https://evil.example/1"), true);
  assert.equal(attempt("data:text/html,x"), true);
  assert.equal(attempt("chrome://gpu"), true);
  assert.equal(attempt("file:///C:/Windows/win.ini"), true);
  assert.equal(attempt("blob:https://evil.example/1", { isMainFrame: false }), false, "frames are left to Chromium's own rules");
});

test("view-source tabs keep showing the address they are the source of", () => {
  const { tabs, views } = openerFixture();
  const source = tabs.createTab("https://a.example/page");
  tabs.viewSource(source);
  const view = views.at(-1);
  view.handlers.get("did-navigate")({}, "view-source:https://a.example/page");
  assert.equal(tabs.getState().tabs.at(-1).url, "https://a.example/page");
});

test("lazy restored tabs hold no view until activated, yet still list their address", () => {
  const { tabs, log } = historyFixture();
  tabs.createTab("https://one.example/");
  const lazy = tabs.createTab("https://two.example/page", { lazy: true, background: true, title: "Two" });
  assert.equal(log.built, 1);
  assert.deepEqual(tabs.getTabViews().map(item => item.id).includes(lazy), false);
  const listed = tabs.getState().tabs.find(tab => tab.id === lazy);
  assert.deepEqual([listed.url, listed.title, listed.pending, listed.canGoBack], ["https://two.example/page", "Two", true, false]);
  // Nothing that touches a view may throw on a view-less tab.
  assert.equal(tabs.zoomTab(lazy, 1) > 1, true);
  assert.equal(tabs.muteTab(lazy, true), true);
  assert.equal(tabs.reload(lazy), false);
  assert.equal(tabs.getTabIdForWebContents({}), null);
  assert.equal(log.built, 1);
  tabs.activateTab(lazy);
  assert.equal(log.built, 2);
  assert.deepEqual(log.loaded.at(-1), "https://two.example/page");
  assert.equal(tabs.getState().tabs.find(tab => tab.id === lazy).pending, false);
});

test("closing a view-less tab works and remembers its address", () => {
  const { tabs } = historyFixture();
  tabs.createTab("https://one.example/");
  const lazy = tabs.createTab("https://two.example/", { lazy: true, background: true });
  assert.equal(tabs.closeTab(lazy), true);
  assert.equal(tabs.listClosedTabs()[0].url, "https://two.example/");
});

test("a sleeping tab drops its view, keeps its history for the session, and wakes with it restored", () => {
  const { tabs, log } = historyFixture();
  const a = tabs.createTab("https://a.example/");
  const b = tabs.createTab("https://b.example/");
  const entries = [{ url: "https://a.example/old", title: "Old" }, { url: "https://a.example/", title: "A" }];
  tabs.getTabViews().find(item => item.id === a).view.webContents.entries = entries;
  assert.equal(tabs.sleepTab(a, { snapshot: null }), true);
  assert.equal(log.closed, 1);
  assert.equal(tabs.getTabViews().some(item => item.id === a), false);
  assert.equal(tabs.getState().tabs.find(tab => tab.id === a).sleeping, true);
  assert.equal(log.built, 2, "no replacement view is built");
  assert.deepEqual(tabs.getSessionHistory(a), { entries, index: 0 });
  assert.equal(tabs.getState().activeTabId, b);
  tabs.activateTab(a);
  assert.equal(log.built, 3);
  assert.deepEqual(log.restored, [{ entries, index: 0 }]);
  assert.equal(tabs.getState().tabs.find(tab => tab.id === a).sleeping, false);
});

test("wakeTab gives a view-less tab a page without activating it", () => {
  const { tabs, log } = historyFixture();
  const first = tabs.createTab("https://one.example/");
  const lazy = tabs.createTab("https://two.example/", { lazy: true, background: true });
  assert.equal(tabs.wakeTab(lazy), true);
  assert.equal(tabs.getTabViews().some(item => item.id === lazy), true);
  assert.equal(tabs.getState().activeTabId, first);
  assert.equal(log.loaded.at(-1), "https://two.example/");
});

test("view-less tabs are serialized into the saved session with their address and history", () => {
  const { tabs } = historyFixture();
  tabs.createTab("https://one.example/");
  const lazy = tabs.createTab("https://two.example/", { lazy: true, background: true });
  const history = { entries: [{ url: "https://s.example/x", title: "X" }, { url: "https://s.example/y", title: "Y" }], index: 1 };
  const withHistory = tabs.createTab(undefined, { lazy: true, background: true, history });
  const session = sessionFromState(tabs.getState(), null, id => tabs.getSessionHistory(id));
  const byUrl = Object.fromEntries(session.tabs.map(tab => [tab.url, tab]));
  assert.equal(Boolean(byUrl["https://two.example/"]), true);
  assert.equal(Boolean(byUrl["https://s.example/y"]), true);
  assert.equal(session.tabs.length, 3);
  assert.equal(tabs.getTabViews().length, 1);
  void lazy; void withHistory;
});

test("a redirect that is cancelled, even after other hops, leaves the tab showing its own page's address", async () => {
  const handlers = new Map();
  const tabs = createTabManager({ attachPageView() {}, createWebContentsView: () => ({ setBounds() {}, webContents: {
    loadURL() {}, on(name, handler) { handlers.set(name, handler); }, setWindowOpenHandler() {}
  } }) });
  tabs.createTab("https://stream.example/watch");
  const redirect = async (url, defaultPrevented) => { handlers.get("will-redirect")({ defaultPrevented, preventDefault() {} }, url, false, true); await Promise.resolve(); };
  handlers.get("did-start-navigation")({}, "https://stream.example/go", false, true);
  await redirect("https://hop.example/", false);
  assert.equal(tabs.getState().tabs[0].url, "https://hop.example/");
  await redirect("https://ads.example/", true);
  assert.equal(tabs.getState().tabs[0].url, "https://stream.example/watch");
});

test("a new tab page that fails to load is tried once more, unless the tab has gone elsewhere", async () => {
  const loaded = [];
  const tabs = createTabManager({
    attachPageView() {}, newTabPage: () => "file:///new.html",
    createWebContentsView: () => ({
      webContents: { loadURL(url) { loaded.push(url); return url.startsWith("file:") ? Promise.reject(new Error("failed")) : Promise.resolve(); }, focus() {}, on() {}, setWindowOpenHandler() {}, setZoomFactor() {}, canGoBack: () => false, canGoForward: () => false }
    })
  });
  const wait = () => new Promise(resolve => setTimeout(resolve, 400));
  const id = tabs.createTab();
  await wait(); await wait();
  assert.deepEqual(loaded, ["file:///new.html", "file:///new.html"]);
  assert.equal(tabs.reopenNewTab(id), true);
  tabs.navigate(id, "https://a.example/");
  assert.equal(tabs.reopenNewTab(id), false);
  loaded.length = 0;
  tabs.navigate(tabs.createTab(), "https://b.example/");
  await wait();
  assert.deepEqual(loaded, ["file:///new.html", "https://b.example/"]);
});

test("a lost page that is not the new tab page is never replaced by it", async () => {
  const loaded = [];
  let shown = "";
  const tabs = createTabManager({
    attachPageView() {}, newTabPage: () => "file:///new.html#films",
    createWebContentsView: () => ({
      webContents: { getURL: () => shown, loadURL(url) { loaded.push(url); return Promise.reject(new Error("failed")); }, focus() {}, on() {}, setWindowOpenHandler() {}, setZoomFactor() {}, canGoBack: () => false, canGoForward: () => false }
    })
  });
  const id = tabs.createTab();
  shown = "file:///C:/docs/report.html"; // opened before the second try
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(loaded.length, 1);
  assert.equal(tabs.reopenNewTab(id), false);
  shown = "about:blank";
  assert.equal(tabs.reopenNewTab(id), false);
  shown = "file:///new.html#";
  assert.equal(tabs.reopenNewTab(id), true);
});

test("pages can be taken out of Back and Forward, never the one on show", () => {
  const entries = ["file:///new.html#a", "https://a.example/", "file:///new.html#b", "https://b.example/", "file:///new.html#c"].map(url => ({ url }));
  let shown = 2;
  const tabs = createTabManager({
    attachPageView() {},
    createWebContentsView: () => ({
      webContents: {
        loadURL() {}, focus() {}, on() {}, setWindowOpenHandler() {}, setZoomFactor() {}, canGoBack: () => false, canGoForward: () => false,
        navigationHistory: { getAllEntries: () => [...entries], getActiveIndex: () => shown, removeEntryAtIndex(at) { entries.splice(at, 1); if (at < shown) shown--; return true; } }
      }
    })
  });
  tabs.createTab("https://a.example/");
  tabs.forgetHistory(url => url.startsWith("file:"));
  assert.deepEqual(entries.map(entry => entry.url), ["https://a.example/", "file:///new.html#b", "https://b.example/"]);
  assert.equal(shown, 1);
});
