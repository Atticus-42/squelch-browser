import { peekBounds } from "./peek.mjs";
import { toastBounds } from "./toast-view.mjs";

const MAX_TOP = 400;
const MAX_LEFT = 480;
const MAX_RIGHT = 80;
// A web panel sits between the page and the panel bar, under its own small header.
export const PANEL_HEADER = 34;
// Rounded page frame (Arc/Zen style): pages float inside a small margin with rounded corners.
export const FRAME_MARGIN = 6;
const FRAME_RADIUS = 10;
const SPLIT_GAP = 6;

// Below 566 px two 280 px pages cannot fit; share the remaining space evenly.
export function splitWidths(width, ratio = 0.5) {
  const available = Math.max(0, Math.floor(width) - SPLIT_GAP);
  const minimumPixels = Math.min(Math.floor(available / 2), Math.max(280, Math.ceil(available * 0.2)));
  const minimum = available >= 560 ? minimumPixels / available : 0.5;
  const clamped = Math.max(minimum, Math.min(1 - minimum, Number.isFinite(ratio) ? ratio : 0.5));
  const first = Math.max(minimumPixels, Math.min(available - minimumPixels, Math.floor(available * clamped)));
  return { first, second: available - first, ratio: clamped };
}

// The browser UI view fills the window; the page view(s) sit over the area the UI leaves
// free (below the toolbar, right of an optional tab sidebar). Two page views share that
// area side by side in split view. While an overlay such as the command bar is open, the
// UI view is raised above the pages.
// Tabs sit in the title bar, like Chrome and Edge: no separate Windows title bar; Windows draws
// its minimize/maximize/close buttons over the strip's right end (the UI leaves room for them).
export const CAPTION_HEIGHT = 38;

export function createFoxWindow({ electron, uiPath, uiPreloadPath, iconPath, chrome = { top: 138, left: 0 }, caption = null, dimmedCaption = null, onSplitLayout = null }) {
  const window = new electron.BaseWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    title: "Squelch Browser",
    backgroundColor: "#0a1819",
    ...(iconPath ? { icon: iconPath } : {}),
    ...(caption ? { titleBarStyle: "hidden", titleBarOverlay: { ...caption, height: CAPTION_HEIGHT } } : {}),
    autoHideMenuBar: true
  });
  let captionHeight = CAPTION_HEIGHT;
  let captionColors = caption;
  let dimmedColors = dimmedCaption;
  let captionDimmed = false;
  window.setMenuBarVisibility(false);
  const uiView = new electron.WebContentsView({
    webPreferences: {
      preload: uiPreloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });
  // Transparent where the browser UI draws nothing, so its popups can float over the page.
  uiView.setBackgroundColor?.("#00000000");
  window.contentView.addChildView(uiView);

  let pageViews = [];
  let splitRatio = 0.5;
  let splitBounds = null;
  let sideView = null;
  let sideWidth = 0;
  let overlay = false;
  let top = chrome.top;
  let left = chrome.left;
  let right = 0;
  let framed = false;
  let peekView = null;
  let onPeekLayout = null;
  let toastView = null;
  // A closed window took its views along. Asking it anything more throws, and that would stop Squelch from quitting.
  const closed = () => window.isDestroyed?.() === true;
  // A page in its own fullscreen (a video's fullscreen button) covers the whole window.
  let fullscreenView = null;
  // The window's caption buttons stay drawn over a page that fills the window (film mode is not OS
  // fullscreen), so while one does they go black with grey symbols to blend into the letterbox.
  const FULLSCREEN_CAPTION = { color: "#000000", symbolColor: "#8a8a8a" };
  const applyCaption = () => {
    if (captionColors) window.setTitleBarOverlay?.({ ...(fullscreenView ? FULLSCREEN_CAPTION : captionDimmed && dimmedColors ? dimmedColors : captionColors), height: captionHeight });
  };
  let toastSize = { width: 0, height: 0 };

  const layout = () => {
    const bounds = window.getContentBounds?.() ?? { width: 1280, height: 820 };
    const pageTop = Math.min(top, bounds.height);
    const margin = framed ? FRAME_MARGIN : 0;
    const pageLeft = Math.min(left, bounds.width) + margin;
    const available = bounds.width - pageLeft - right - margin;
    const panel = sideView ? Math.min(sideWidth, Math.max(0, available - 320)) : 0;
    const width = Math.max(0, available - (panel ? panel + margin : 0));
    const height = Math.max(0, bounds.height - pageTop - margin);
    const area = { x: pageLeft, y: pageTop, width, height };
    if (peekView) {
      const preview = peekBounds(area);
      peekView.setBounds(preview.page);
      onPeekLayout?.({ area, ...preview });
    }
    uiView.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
    toastView?.setBounds(toastBounds(area, toastSize));
    sideView?.setBounds({ x: bounds.width - right - margin - panel, y: pageTop + PANEL_HEADER, width: panel, height: Math.max(0, height - PANEL_HEADER) });
    if (pageViews.length === 2) {
      // The chosen ratio is kept as chosen; only the layout is clamped, so a window narrowed and widened
      // again gets the same split back.
      const { first, second, ratio } = splitWidths(width, splitRatio);
      pageViews[0].setBounds({ x: pageLeft, y: pageTop, width: first, height });
      pageViews[1].setBounds({ x: pageLeft + first + SPLIT_GAP, y: pageTop, width: second, height });
      splitBounds = { area, divider: { x: pageLeft + first, y: pageTop, width: Math.min(width, SPLIT_GAP), height }, ratio };
    } else {
      pageViews[0]?.setBounds({ x: pageLeft, y: pageTop, width, height });
      splitBounds = null;
    }
    fullscreenView?.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
    onSplitLayout?.(splitBounds);
  };

  // Adding a view that's already there only moves it to the top. The browser UI is never taken
  // out, because removing it blurs the address bar mid-typing (and the typed text was lost).
  const stack = () => {
    restack();
    // A toast floats over everything, below the toolbar.
    if (toastView) window.contentView.addChildView(toastView);
    // A fullscreen page covers even that.
    if (fullscreenView) window.contentView.addChildView(fullscreenView);
  };
  const restack = () => {
    const pages = sideView ? [...pageViews, sideView] : pageViews;
    if (peekView) {
      for (const view of pages) window.contentView.addChildView(view);
      if (overlay) {
        window.contentView.addChildView(peekView);
        window.contentView.addChildView(uiView);
      } else {
        window.contentView.addChildView(uiView);
        window.contentView.addChildView(peekView);
      }
    } else if (overlay) {
      for (const view of pages) window.contentView.addChildView(view);
      window.contentView.addChildView(uiView);
    } else {
      for (const view of pages) window.contentView.addChildView(view);
    }
  };

  const round = view => view?.setBorderRadius?.(framed ? FRAME_RADIUS : 0);

  function attachPageViews(views) {
    const next = views.filter(Boolean).slice(0, 2);
    next.forEach(round);
    if (fullscreenView && !next.includes(fullscreenView)) fullscreenView = null;
    for (const view of pageViews) if (!next.includes(view)) window.contentView.removeChildView(view);
    pageViews = next;
    stack();
    layout();
  }

  window.on("resize", layout);
  layout();
  void uiView.webContents.loadFile(uiPath);
  return {
    window,
    uiView,
    attachPageView(view) {
      attachPageViews(view ? [view] : []);
    },
    attachPageViews,
    get splitRatio() { return splitRatio; },
    splitBounds: () => splitBounds,
    setSplitRatio(ratio) {
      if (!Number.isFinite(ratio)) return false;
      splitRatio = Math.min(0.9, Math.max(0.1, ratio));
      layout();
      return true;
    },
    attachPeekView(view, onLayout = null) {
      if (closed()) { peekView = null; onPeekLayout = null; return; }
      if (peekView && peekView !== view) window.contentView.removeChildView(peekView);
      peekView = view ?? null;
      onPeekLayout = onLayout;
      peekView?.setBorderRadius?.(12);
      stack();
      layout();
    },
    // Shows a web panel (or none) of the given width at the right, beside the page.
    attachSideView(view, width = 420) {
      if (closed()) { sideView = null; return; }
      if (sideView && sideView !== view) window.contentView.removeChildView(sideView);
      sideView = view ?? null;
      round(sideView);
      sideWidth = Math.round(Math.min(Math.max(Number(width) || 420, 280), 900));
      stack();
      layout();
    },
    // The page area the panel leaves, so the browser UI can draw the panel's header above it.
    panelBounds() {
      const bounds = window.getContentBounds?.() ?? { width: 1280, height: 820 };
      const margin = framed ? FRAME_MARGIN : 0;
      return sideView ? { right: right + margin, width: Math.min(sideWidth, Math.max(0, bounds.width - left - right - 2 * margin - 320)) } : null;
    },
    setFramed(value) {
      framed = Boolean(value);
      [...pageViews, sideView].forEach(round);
      layout();
    },
    // dimmed: the same buttons under the command bar's scrim. Both come together, so a theme change while
    // the bar is open stays dimmed and closing the bar restores the new theme's colors.
    setCaption(colors, dimmed = null) {
      if (!captionColors || !colors) return false;
      captionColors = colors;
      dimmedColors = dimmed;
      applyCaption();
      return true;
    },
    setCaptionDimmed(value) {
      if (captionDimmed === Boolean(value)) return;
      captionDimmed = Boolean(value);
      applyCaption();
    },
    setChrome(next) {
      const nextTop = Number(next?.top);
      const nextLeft = Number(next?.left);
      const nextRight = Number(next?.right ?? 0);
      if (!Number.isFinite(nextTop) || !Number.isFinite(nextLeft) || !Number.isFinite(nextRight)) return false;
      top = Math.round(Math.min(Math.max(nextTop, 0), MAX_TOP));
      left = Math.round(Math.min(Math.max(nextLeft, 0), MAX_LEFT));
      right = Math.round(Math.min(Math.max(nextRight, 0), MAX_RIGHT));
      // The caption buttons are as tall as the strip they sit on (tab strip, or toolbar with side tabs).
      const nextCaption = Math.round(Number(next?.caption));
      if (captionColors && Number.isFinite(nextCaption) && nextCaption >= 24 && nextCaption <= 80 && nextCaption !== captionHeight) {
        captionHeight = nextCaption;
        applyCaption();
      }
      layout();
      return true;
    },
    // A page entering its own fullscreen (or null when it leaves): it covers the whole window, square
    // cornered and above the browser UI, until it leaves.
    setPageFullscreen(view) {
      const next = view && pageViews.includes(view) ? view : null;
      if (next === fullscreenView) return;
      const previous = fullscreenView;
      fullscreenView = next;
      next?.setBorderRadius?.(0);
      round(previous);
      stack();
      layout();
      applyCaption();
    },
    // The toast view (or none), drawn at the page's top-right corner just below the toolbar.
    attachToastView(view) {
      if (toastView === (view ?? null)) return;
      if (closed()) { toastView = null; return; }
      if (toastView) window.contentView.removeChildView(toastView);
      toastView = view ?? null;
      toastSize = { width: 0, height: 0 };
      stack();
      layout();
    },
    setToastSize(size) {
      toastSize = { width: Number(size?.width) || 0, height: Number(size?.height) || 0 };
      layout();
    },
    setOverlay(value) {
      overlay = Boolean(value);
      stack();
      return true;
    }
  };
}
