import test from "node:test";
import assert from "node:assert/strict";

import { createFoxWindow } from "../window.mjs";
import * as windowModule from "../window.mjs";

test("splitWidths preserves the gap, rounds pixels, and clamps both pane minimums", () => {
  assert.equal(typeof windowModule.splitWidths, "function");
  for (const [width, ratio, first, second] of [
    [1006, 0.5, 500, 500], [1007, 0.333, 333, 668],
    [1006, 0.1, 280, 720], [1006, 0.9, 720, 280],
    [2006, -1, 400, 1600], [2006, 2, 1600, 400],
    [2007, 0.1, 401, 1600], [2007, 0.9, 1600, 401],
    [406, 0.9, 200, 200], [0, 0.5, 0, 0], [4, 0.5, 0, 0],
    [1006, NaN, 500, 500], [1006, Infinity, 500, 500]
  ]) {
    const result = windowModule.splitWidths(width, ratio);
    assert.equal(result.first, first, `${width}, ${ratio}: first`);
    assert.equal(result.second, second, `${width}, ${ratio}: second`);
  }
});

test("creates a sandboxed local UI view with context isolation and no Node integration", () => {
  let viewOptions;
  const children = [];
  const window = {
    setMenuBarVisibility() {},
    getContentBounds: () => ({ width: 1000, height: 700 }),
    contentView: {
      addChildView(view) { const index = children.indexOf(view); if (index >= 0) children.splice(index, 1); children.push(view); },
      removeChildView(view) { children.splice(children.indexOf(view), 1); }
    },
    on() {}
  };
  let windowOptions;
  class BaseWindow { constructor(options) { windowOptions = options; return window; } }
  class WebContentsView {
    constructor(options) { viewOptions = options; this.webContents = { loadFile() {} }; }
    setBounds(bounds) { this.bounds = bounds; }
  }
  const electron = { BaseWindow, WebContentsView };

  const result = createFoxWindow({ electron, uiPath: "ui/index.html", uiPreloadPath: "preload-ui.mjs", iconPath: "assets/squelch.png" });

  assert.equal(result.window, window);
  assert.equal(windowOptions.icon, "assets/squelch.png");
  assert.equal(viewOptions.webPreferences.nodeIntegration, false);
  assert.equal(viewOptions.webPreferences.contextIsolation, true);
  assert.equal(viewOptions.webPreferences.sandbox, true);
  assert.equal(viewOptions.webPreferences.preload, "preload-ui.mjs");
  assert.deepEqual(result.uiView.bounds, { x: 0, y: 0, width: 1000, height: 700 });
  const pageView = { setBounds(bounds) { this.bounds = bounds; } };
  result.attachPageView(pageView);
  assert.deepEqual(children, [result.uiView, pageView]);
  assert.deepEqual(pageView.bounds, { x: 0, y: 138, width: 1000, height: 562 });

  assert.equal(result.setChrome({ top: 84, left: 240 }), true);
  assert.deepEqual(pageView.bounds, { x: 240, y: 84, width: 760, height: 616 });
  assert.equal(result.setChrome({ top: 9999, left: -5 }), true);
  assert.deepEqual(pageView.bounds, { x: 0, y: 400, width: 1000, height: 300 });
  assert.equal(result.setChrome({ top: "x", left: 0 }), false);

  result.setOverlay(true);
  assert.deepEqual(children, [pageView, result.uiView]);
  result.setOverlay(false);
  assert.deepEqual(children, [result.uiView, pageView]);
});

test("lays out two pages side by side in split view and back to one", () => {
  const children = [];
  const window = {
    setMenuBarVisibility() {},
    getContentBounds: () => ({ width: 1006, height: 700 }),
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
  const result = createFoxWindow({ electron: { BaseWindow, WebContentsView }, uiPath: "ui/index.html", uiPreloadPath: "p.cjs", chrome: { top: 100, left: 0 } });
  const left = { setBounds(bounds) { this.bounds = bounds; } };
  const right = { setBounds(bounds) { this.bounds = bounds; } };
  result.attachPageViews([left, right]);
  assert.deepEqual(children, [result.uiView, left, right]);
  assert.deepEqual(left.bounds, { x: 0, y: 100, width: 500, height: 600 });
  assert.deepEqual(right.bounds, { x: 506, y: 100, width: 500, height: 600 });
  assert.equal(result.splitRatio, 0.5);
  result.setSplitRatio(0.65);
  assert.equal(result.splitRatio, 0.65);
  assert.deepEqual(left.bounds, { x: 0, y: 100, width: 650, height: 600 });
  assert.deepEqual(right.bounds, { x: 656, y: 100, width: 350, height: 600 });
  assert.deepEqual(result.splitBounds().divider, { x: 650, y: 100, width: 6, height: 600 });
  result.setSplitRatio(0.1);
  assert.equal(result.splitRatio, 0.1, "the chosen ratio is kept; only the layout is clamped");
  assert.equal(left.bounds.width, 280);
  result.setSplitRatio(0.5);
  result.attachPageView(right);
  assert.deepEqual(children, [result.uiView, right]);
  assert.deepEqual(right.bounds, { x: 0, y: 100, width: 1006, height: 600 });
});
