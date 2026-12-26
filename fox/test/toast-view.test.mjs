import test from "node:test";
import assert from "node:assert/strict";

import { createToastController, sanitizeToast, toastBounds, TOAST_IDLE_CLOSE_MS, TOAST_MARGIN, TOAST_RIGHT } from "../toast-view.mjs";
import { createFoxWindow } from "../window.mjs";

test("a toast sits at the page's top-right corner, below the toolbar, and fits the page", () => {
  const area = { x: 0, y: 92, width: 1200, height: 700 };
  assert.deepEqual(toastBounds(area, { width: 300, height: 36 }), { x: 1200 - TOAST_RIGHT - 300, y: 92 + TOAST_MARGIN, width: 300, height: 36 });
  const narrow = toastBounds({ x: 240, y: 84, width: 200, height: 400 }, { width: 900, height: 36 });
  assert.equal(narrow.width, 200 - TOAST_MARGIN - TOAST_RIGHT);
  assert.equal(narrow.x, 240 + TOAST_MARGIN);
  assert.ok(narrow.y >= 84, "never above the page, where the toolbar is");
  assert.deepEqual(toastBounds(area, { width: "x", height: -5 }), { x: 1200 - TOAST_RIGHT, y: 102, width: 0, height: 0 });
});

test("only a well-formed toast is drawn", () => {
  assert.equal(sanitizeToast(null), null);
  assert.equal(sanitizeToast({ parts: "Hi" }), null);
  assert.equal(sanitizeToast({ parts: [{ text: "  " }] }), null);
  const toast = sanitizeToast({
    parts: [{ text: "Bookmark added " }, { text: "Edit", button: true }, { text: 5 }],
    focused: 3,
    style: { background: "rgb(254, 213, 4)", color: "url(javascript:alert(1)) ; x", font: "\"Segoe UI\", sans-serif" }
  });
  assert.deepEqual(toast.parts, [{ text: "Bookmark added ", button: false, disabled: false }, { text: "Edit", button: true, disabled: false }]);
  assert.equal(toast.focused, -1, "a focus index past the buttons is dropped");
  assert.equal(toast.style.background, "rgb(254, 213, 4)");
  assert.equal(toast.style.color, undefined, "anything that isn't a plain colour or font is dropped");
  assert.equal(toast.style.font, "\"Segoe UI\", sans-serif");
  assert.equal(sanitizeToast({ parts: [{ text: "x".repeat(500) }] }).parts[0].text.length, 200);
});

function harness() {
  const attached = [];
  const sizes = [];
  const events = [];
  const created = [];
  const timers = [];
  let focusedPage = 0;
  const foxWindow = { attachToastView: view => attached.push(view), setToastSize: size => sizes.push(size) };
  const createView = options => {
    const listeners = {};
    const view = {
      options,
      sent: [],
      webContents: {
        destroyed: false,
        focused: false,
        on: (name, listener) => { listeners[name] = listener; },
        loadFile: path => { view.loaded = path; },
        send: (channel, value) => view.sent.push([channel, value]),
        isDestroyed: () => view.webContents.destroyed,
        isFocused: () => view.webContents.focused,
        close: () => { view.webContents.destroyed = true; }
      },
      finishLoad: () => listeners["did-finish-load"]?.()
    };
    created.push(view);
    return view;
  };
  const controller = createToastController({
    createView, foxWindow, htmlPath: "ui/toast.html", preloadPath: "preload-toast.cjs",
    onEvent: event => events.push(event),
    focusPage: () => { focusedPage++; },
    setTimer: (run, ms) => { timers.push({ run, ms }); return timers.length; },
    clearTimer: id => { if (id) timers[id - 1].cleared = true; }
  });
  return { controller, attached, sizes, events, created, timers, focusedPage: () => focusedPage };
}

const bookmarkToast = { parts: [{ text: "Bookmark added " }, { text: "Edit", button: true }] };

test("the toast view is made on first use, sandboxed, and draws once its page has loaded", () => {
  const { controller, attached, created } = harness();
  assert.equal(created.length, 0, "no view until a toast shows");
  assert.equal(controller.show(bookmarkToast), true);
  assert.equal(created.length, 1);
  const [view] = created;
  assert.equal(view.loaded, "ui/toast.html");
  assert.equal(view.options.webPreferences.sandbox, true);
  assert.equal(view.options.webPreferences.contextIsolation, true);
  assert.equal(view.options.webPreferences.nodeIntegration, false);
  assert.equal(view.options.webPreferences.preload, "preload-toast.cjs");
  assert.deepEqual(attached, [view]);
  assert.equal(view.sent.length, 0, "nothing is sent before the page loads");
  view.finishLoad();
  assert.equal(view.sent[0][0], "fox:toast:render");
  assert.equal(view.sent[0][1].parts[1].text, "Edit");
  controller.show({ parts: [{ text: "Bookmark removed" }] });
  assert.equal(created.length, 1, "the view is reused");
  assert.equal(view.sent.at(-1)[1].parts[0].text, "Bookmark removed");
  assert.equal(controller.owns(view.webContents), true);
  assert.equal(controller.owns({}), false);
});

test("hiding takes the view off the page, and an idle view is closed to save memory", () => {
  const { controller, attached, created, timers } = harness();
  controller.show(bookmarkToast);
  assert.equal(controller.hide(), true);
  assert.equal(attached.at(-1), null);
  assert.equal(timers.at(-1).ms, TOAST_IDLE_CLOSE_MS);
  controller.show(bookmarkToast);
  assert.equal(timers.at(-1).cleared, true, "a new toast keeps the view");
  controller.hide();
  timers.at(-1).run();
  assert.equal(created[0].webContents.destroyed, true);
  controller.show(bookmarkToast);
  assert.equal(created.length, 2, "the next toast makes a fresh view");
});

test("a clicked toast hands keyboard focus back to the page when it goes away", () => {
  const { controller, created, focusedPage } = harness();
  controller.show(bookmarkToast);
  created[0].webContents.focused = true;
  controller.hide();
  assert.equal(focusedPage(), 1);
});

test("size, clicks and hovers from the toast view are checked and passed on", () => {
  const { controller, sizes, events } = harness();
  assert.equal(controller.receive("fox:toast:click", 0), false, "nothing to click while no toast shows");
  controller.show(bookmarkToast);
  assert.equal(controller.receive("fox:toast:size", { width: 180, height: 36 }), true);
  assert.deepEqual(sizes, [{ width: 180, height: 36 }]);
  assert.equal(controller.receive("fox:toast:size", { width: "big" }), false);
  assert.equal(controller.receive("fox:toast:click", 0), true);
  assert.equal(controller.receive("fox:toast:click", 1), false, "there is only one button");
  assert.equal(controller.receive("fox:toast:click", "0"), false);
  assert.equal(controller.receive("fox:toast:hover", true), true);
  assert.equal(controller.receive("fox:other", 1), false);
  assert.deepEqual(events, [{ type: "click", index: 0 }, { type: "hover", inside: true }]);
});

test("the window draws the toast view on top, at the page's top-right, and removes it", () => {
  const children = [];
  const window = {
    setMenuBarVisibility() {},
    getContentBounds: () => ({ width: 1000, height: 700 }),
    contentView: {
      addChildView(view) { const index = children.indexOf(view); if (index >= 0) children.splice(index, 1); children.push(view); },
      removeChildView(view) { const index = children.indexOf(view); if (index >= 0) children.splice(index, 1); }
    },
    on() {}
  };
  class BaseWindow { constructor() { return window; } }
  class WebContentsView {
    constructor() { this.webContents = { loadFile() {} }; }
    setBounds(bounds) { this.bounds = bounds; }
  }
  const result = createFoxWindow({ electron: { BaseWindow, WebContentsView }, uiPath: "ui/index.html", uiPreloadPath: "p.cjs", chrome: { top: 92, left: 0 } });
  const page = { setBounds(bounds) { this.bounds = bounds; } };
  const toast = { setBounds(bounds) { this.bounds = bounds; } };
  result.attachPageView(page);
  result.attachToastView(toast);
  assert.deepEqual(children, [result.uiView, page, toast]);
  assert.equal(toast.bounds.width, 0, "nothing shows until the toast reports its size");
  result.setToastSize({ width: 220, height: 36 });
  assert.deepEqual(toast.bounds, { x: 1000 - TOAST_RIGHT - 220, y: 92 + TOAST_MARGIN, width: 220, height: 36 });
  result.setOverlay(true);
  assert.equal(children.at(-1), toast, "the toast stays above the raised browser UI");
  result.setOverlay(false);
  result.attachPageView({ setBounds() {} });
  assert.equal(children.at(-1), toast, "and above a newly shown page");
  result.attachToastView(null);
  assert.equal(children.includes(toast), false);
});

test("closing a window that shows a toast is quiet: nothing is asked of the closed window", () => {
  let destroyed = false;
  const alive = () => { if (destroyed) throw new TypeError("Object has been destroyed"); };
  const window = {
    setMenuBarVisibility() {}, on() {}, isDestroyed: () => destroyed,
    getContentBounds() { alive(); return { width: 1000, height: 700 }; },
    get contentView() { alive(); return { addChildView() {}, removeChildView() {} }; }
  };
  class BaseWindow { constructor() { return window; } }
  class WebContentsView { constructor() { this.webContents = { loadFile() {} }; } setBounds() {} }
  const foxWindow = createFoxWindow({ electron: { BaseWindow, WebContentsView }, uiPath: "ui/index.html", uiPreloadPath: "p.cjs", chrome: { top: 92, left: 0 } });
  const toast = createToastController({ createView: () => ({ setBounds() {}, webContents: { loadFile: async () => {}, isDestroyed: () => destroyed } }), foxWindow, htmlPath: "t.html", preloadPath: "p.cjs", onEvent() {}, setTimer: () => 1, clearTimer() {} });
  assert.equal(toast.show({ parts: [{ text: "Squelch 9.0.0 is ready" }] }), true);
  destroyed = true;
  assert.doesNotThrow(() => toast.close());
  assert.doesNotThrow(() => toast.hide());
});
