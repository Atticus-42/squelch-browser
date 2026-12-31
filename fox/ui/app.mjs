import { installShield } from "./shield-popover.mjs";
import { createPeekUi } from "./peek.mjs";
import { normalizeNavigationUrl, resolveAddressInput } from "../url-policy.mjs";
import { inlineCompletion } from "../omnibox.mjs";
import { createBoostsUi } from "./boosts.mjs";
import { progressKey } from "../film-key.mjs";
import { drawCover } from "./film-cover.mjs";
import { heldPlace } from "./held-place.mjs";
import { formatLeft } from "./film-info.mjs";
import { filmHeading, filmRows, timeLimit } from "./film-rows.mjs";
import { cleanRecents, emptyQueryOrder, FOCUS_COMMAND, FOCUS_MINUTES, focusChoiceIndex, GROUP_LIMITS, leadingCommandCount, matchesQuery, rankCommands, rememberCommand, stepFocusChoice } from "./palette-model.mjs";

const fox = window.foxBrowser;
const peekUi = createPeekUi(fox);
const $ = selector => document.querySelector(selector);
const tabs = $("#tabs");
const address = $("#address");
const addressIcon = $("#address-icon");
const bookmarkBar = $("#bookmark-bar");
const bookmarkToggle = $("#bookmark-toggle");
const palette = $("#palette");
const paletteInput = $("#palette-input");
const paletteResults = $("#palette-results");
const toastBox = $("#toast");
const findBar = $("#find-bar");
const findInput = $("#find-input");
const findCount = $("#find-count");
const zoomBadge = $("#zoom-badge");
const suggestionsBox = $("#suggestions");
const downloadsButton = $("#downloads-button");
const downloadsLayer = $("#downloads-layer");
const downloadsList = $("#downloads-list");

// Several popups can be open; the UI layer sits above the page while any of them is.
const openOverlays = new Set();
// Popovers return to their opener; Tab can leave instead of cycling focus.
const overlayFocus = new Map();
const focusSurfaces = {
  palette: "#palette-panel", downloads: "#downloads-panel", media: "#media-panel",
  sound: "#sound-panel", panels: "#panel-picker", "page-tools": "#page-tools-menu"
};
const focusable = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]';
function surfaceControls(surface) {
  return [...surface.querySelectorAll(focusable)].filter(element => !element.closest("[hidden]") && element.tabIndex >= 0);
}
function overlay(name, open, { refocusPage = true, keepFocus = false } = {}) {
  const surface = focusSurfaces[name] && $(focusSurfaces[name]);
  const wasOpen = openOverlays.has(name);
  if (surface && open && !wasOpen) {
    overlayFocus.set(name, { element: document.activeElement, tabId: document.activeElement?.closest(".tab")?.dataset.tabId });
    queueMicrotask(() => {
      if (!openOverlays.has(name)) return;
      const target = surfaceControls(surface)[0] ?? surface;
      if (target === surface) surface.tabIndex = -1;
      target.focus({ preventScroll: true });
    });
  }
  const savedFocus = !open && wasOpen ? overlayFocus.get(name) : null;
  const opener = savedFocus?.element?.isConnected ? savedFocus.element
    : savedFocus?.tabId ? [...tabs.querySelectorAll(".tab")].find(item => item.dataset.tabId === savedFocus.tabId) ?? tabs.querySelector('.tab[tabindex="0"]') : null;
  const restore = opener?.isConnected && !opener.closest("[hidden]") && opener !== document.body;
  const before = openOverlays.size > 0;
  if (open) openOverlays.add(name);
  else openOverlays.delete(name);
  const after = openOverlays.size > 0;
  // A popup opened while only hover-shown toolbars hold the UI up (without the keyboard) still asks for it.
  const onlyHoverHeld = open && !wasOpen && !keepFocus && before && [...openOverlays].every(other => other === name || other === "autohide");
  if (before !== after || onlyHoverHeld) fox.setOverlay?.(after, { refocusPage: restore ? false : refocusPage, keepFocus });
  if (!open) overlayFocus.delete(name);
  if (restore) opener.focus({ preventScroll: true });
}
// The native pages leave this six-pixel strip exposed. During a drag the existing
// overlay ownership keeps the UI above both pages without dismissing other popups.
const splitDivider = document.createElement("div");
splitDivider.id = "split-divider";
splitDivider.hidden = true;
splitDivider.title = "Drag or use the arrow keys to resize pages; double-click to reset";
splitDivider.tabIndex = 0;
splitDivider.setAttribute("role", "separator");
splitDivider.setAttribute("aria-orientation", "vertical");
splitDivider.setAttribute("aria-label", "Resize split pages");
splitDivider.setAttribute("aria-valuemin", "10");
splitDivider.setAttribute("aria-valuemax", "90");
document.body.append(splitDivider);
let splitGeometry = null;
let splitDrag = null;
let splitFrame = null;
let pendingSplitRatio = null;

function flushSplitRatio() {
  splitFrame = null;
  if (pendingSplitRatio === null) return;
  const ratio = pendingSplitRatio;
  pendingSplitRatio = null;
  void fox.setSplitRatio?.(ratio);
}

function finishSplitDrag(commit = false) {
  if (!splitDrag) return;
  const pointerId = splitDrag.pointerId;
  splitDrag = null;
  if (splitFrame !== null) window.cancelAnimationFrame(splitFrame);
  splitFrame = null;
  if (commit) flushSplitRatio();
  pendingSplitRatio = null;
  if (splitDivider.hasPointerCapture?.(pointerId)) splitDivider.releasePointerCapture(pointerId);
  document.body.classList.remove("split-resizing");
  overlay("split-resize", false, { refocusPage: false });
}

function renderSplitBounds(bounds) {
  splitGeometry = bounds;
  splitDivider.hidden = !bounds?.divider;
  if (!bounds?.divider) return finishSplitDrag();
  const { x, y, width, height } = bounds.divider;
  Object.assign(splitDivider.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
  announceSplit(bounds.ratio);
}
function announceSplit(ratio) {
  splitDivider.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
}
// Arrows move by 2%, Home and End go to the limits, Enter evens the pages out.
splitDivider.addEventListener("keydown", event => {
  if (!splitGeometry || event.ctrlKey || event.altKey || event.metaKey) return;
  const now = splitGeometry.ratio;
  const next = { ArrowLeft: now - 0.02, ArrowRight: now + 0.02, Home: 0.1, End: 0.9, Enter: 0.5 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  // Kept here too, so a held key adds up before the new layout comes back.
  splitGeometry = { ...splitGeometry, ratio: Math.max(0.1, Math.min(0.9, Math.round(next * 1000) / 1000)) };
  announceSplit(splitGeometry.ratio);
  void fox.setSplitRatio?.(splitGeometry.ratio);
});

splitDivider.addEventListener("pointerdown", event => {
  if (event.button !== 0 || splitDrag || !splitGeometry) return;
  event.preventDefault();
  splitDrag = { pointerId: event.pointerId, offset: event.clientX - splitGeometry.divider.x };
  splitDivider.setPointerCapture?.(event.pointerId);
  document.body.classList.add("split-resizing");
  overlay("split-resize", true, { refocusPage: false });
});
function queueSplitPointer(event) {
  if (!splitDrag || event.pointerId !== splitDrag.pointerId || !splitGeometry) return;
  const { area, divider } = splitGeometry;
  const available = area.width - divider.width;
  if (available <= 0) return;
  splitDrag.moved = true;
  pendingSplitRatio = Math.max(0.1, Math.min(0.9, (event.clientX - area.x - splitDrag.offset) / available));
  if (splitFrame === null) splitFrame = window.requestAnimationFrame(flushSplitRatio);
}
window.addEventListener("pointermove", queueSplitPointer);
window.addEventListener("pointerup", event => {
  if (!splitDrag || event.pointerId !== splitDrag.pointerId) return;
  if (splitDrag.moved) queueSplitPointer(event);
  finishSplitDrag(true);
});
window.addEventListener("pointercancel", event => {
  if (splitDrag && event.pointerId === splitDrag.pointerId) finishSplitDrag();
});
splitDivider.addEventListener("lostpointercapture", () => finishSplitDrag());
window.addEventListener("blur", () => finishSplitDrag());
splitDivider.addEventListener("dblclick", () => { void fox.setSplitRatio?.(0.5); });
let splitBoundsReceived = false;
fox.onSplitBounds?.(bounds => { splitBoundsReceived = true; renderSplitBounds(bounds); });
void fox.getSplitBounds?.()?.then(bounds => { if (!splitBoundsReceived) renderSplitBounds(bounds); });

const shieldPopover = installShield(fox, overlay);
let shieldClearState = { id: null, url: "", busy: false };
function isClearableSiteUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}
function resetShieldClear(active) {
  const canClear = isClearableSiteUrl(active?.url);
  const section = $("#shield-clear-section");
  const start = $("#shield-clear");
  const confirmBox = $("#shield-clear-confirm");
  const yes = $("#shield-clear-yes");
  const cancel = $("#shield-clear-cancel");
  if (!section || !start || !confirmBox || !yes || !cancel) return;
  section.hidden = !canClear;
  start.hidden = false;
  start.disabled = !canClear;
  confirmBox.hidden = true;
  // Keep hidden buttons disabled so shield-popover's Tab focus trap skips them.
  yes.disabled = true;
  cancel.disabled = true;
  shieldClearState = { id: active?.id ?? null, url: active?.url ?? "", busy: false };
}
$("#shield")?.addEventListener("click", () => {
  const active = state.tabs?.find(tab => tab.id === state.activeTabId);
  resetShieldClear(active);
});
$("#shield-clear")?.addEventListener("click", () => {
  const start = $("#shield-clear");
  const confirmBox = $("#shield-clear-confirm");
  const yes = $("#shield-clear-yes");
  const cancel = $("#shield-clear-cancel");
  if (!start || !confirmBox || !yes || !cancel || start.disabled) return;
  start.hidden = true;
  start.disabled = true;
  confirmBox.hidden = false;
  yes.disabled = false;
  cancel.disabled = false;
  cancel.focus();
});
$("#shield-clear-cancel")?.addEventListener("click", () => {
  const active = state.tabs?.find(tab => tab.id === state.activeTabId);
  resetShieldClear(active);
  $("#shield-clear")?.focus();
});
$("#shield-clear-yes")?.addEventListener("click", async () => {
  if (shieldClearState.busy) return;
  const tabId = state.activeTabId;
  if (!tabId) return;
  shieldClearState.busy = true;
  const yes = $("#shield-clear-yes");
  const cancel = $("#shield-clear-cancel");
  if (yes) yes.disabled = true;
  if (cancel) cancel.disabled = true;
  try {
    const result = await fox.clearSiteData?.(tabId);
    if (!$("#shield-layer")?.hidden) $("#shield-close")?.click();
    if (result?.ok === false && result?.error) showToast(result.error);
  } finally {
    const active = state.tabs?.find(tab => tab.id === state.activeTabId);
    resetShieldClear(active);
  }
});
let state = { tabs: [], activeTabId: null, bookmarks: [], ui: {}, shortcuts: {} };
const boostsUi = createBoostsUi({ fox, overlay, getState: () => state });
let editingAddress = false;
// What the person typed in the address bar, per tab, kept (as in Chrome) when the bar loses focus;
// cleared when they go somewhere, the tab goes to another page, or they press Esc.
const typedAddress = new Map();
const shownAddress = tab => {
  const typed = typedAddress.get(tab?.id);
  if (typed && typed.url === (tab?.url ?? "")) return typed.text;
  if (typed) typedAddress.delete(tab.id);
  return tab?.url || tab?.localUrl || "";
};
const nextFrame = window.requestAnimationFrame?.bind(window) ?? (callback => setTimeout(callback, 0));

function withShortcut(label, name) {
  const keys = state.shortcuts?.[name];
  return keys ? `${label} (${keys})` : label;
}

function setTooltip(element, label, name) {
  element.title = withShortcut(label, name);
  element.setAttribute("aria-label", label);
}

// Some toolbar buttons only show while they are of use. When one goes away with the keyboard on it, the
// keyboard moves to the button beside it instead of being lost.
function showToolbarButton(button, show) {
  if (button.hidden === !show) return;
  const focused = document.activeElement === button;
  button.hidden = !show;
  if (show || !focused) return;
  const others = [...document.querySelectorAll(".toolbar button")]
    .filter(other => !other.closest("[hidden]") && !other.disabled && !other.classList.contains("omni-folded"));
  const next = others.find(other => button.compareDocumentPosition(other) & 4); // 4: comes after it
  (next ?? others.at(-1) ?? address).focus({ preventScroll: true });
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./u, ""); } catch { return ""; }
}

// First letter of the site's main name ("wikipedia" for en.wikipedia.org), or of the title for IPs and localhost.
function siteLetter(url, title) {
  const host = hostOf(url);
  const parts = host.split(".");
  const name = !host || host === "localhost" || /^[\d.]+$|:/u.test(host) ? title : parts.length > 1 ? parts.at(-2) : parts[0];
  return (name || title || "•").trim().charAt(0).toUpperCase() || "•";
}

const SPIN_MS = 800;
function nowBolt() {
  const bolt = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  bolt.setAttribute("class", "now");
  bolt.setAttribute("viewBox", "4 0 24 32");
  bolt.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
  shape.setAttribute("d", "M20 1 5 18h9l-4 13 17-19h-9l5-11z");
  bolt.append(shape);
  return bolt;
}

function favicon(tab) {
  if (tab.loading) {
    const spinner = document.createElement("span");
    spinner.className = "spinner";
    // The tab strip is redrawn on every change to any tab, and a new spinner would start its turn
    // again each time, so a page that keeps changing while it loads left it looking frozen. Every
    // spinner joins the same clock instead (one turn is SPIN_MS, as in app.css).
    spinner.style.animationDelay = `-${Math.round(performance.now() % SPIN_MS)}ms`;
    return spinner;
  }
  if (tab.favicon) {
    const image = document.createElement("img");
    image.className = "favicon";
    image.alt = "";
    image.src = tab.favicon;
    image.addEventListener("error", () => image.replaceWith(letterIcon(tab)), { once: true });
    return image;
  }
  return letterIcon(tab);
}

function letterIcon(tab) {
  const letter = document.createElement("span");
  letter.className = "favicon";
  letter.textContent = siteLetter(tab.url, tab.title);
  return letter;
}

/* Tab hover previews (like Chrome's hover cards): title, site and a picture of the tab. */
let previewTimer = null;
let previewFor = null;
function hidePreview() {
  clearTimeout(previewTimer);
  previewFor = null;
  if ($("#tab-preview").hidden) return;
  $("#tab-preview").hidden = true;
  overlay("tab-preview", false, { refocusPage: false });
}
function schedulePreview(tab, item) {
  clearTimeout(previewTimer);
  if (!state.ui?.tabPreviews || dragId) return;
  previewTimer = setTimeout(async () => {
    previewFor = tab.id;
    const picture = tab.id === state.activeTabId ? null : await fox.tabPreview?.(tab.id);
    if (previewFor !== tab.id || !item.isConnected) return;
    const card = $("#tab-preview");
    const image = $("#tab-preview-image");
    image.hidden = !picture;
    if (picture) image.src = picture;
    $("#tab-preview-title").textContent = tab.title || tab.url || "New tab";
    $("#tab-preview-host").textContent = `${hostOf(tab.url) || (tab.url ? tab.url : "New tab")}${tab.sleeping ? " · sleeping" : ""}${tab.audible ? " · playing sound" : ""}`;
    const rect = item.getBoundingClientRect();
    const vertical = document.body.classList.contains("vertical");
    card.style.left = `${Math.round(vertical ? rect.right + 8 : Math.min(rect.left, window.innerWidth - 270))}px`;
    card.style.top = `${Math.round(vertical ? rect.top : rect.bottom + 6)}px`;
    card.hidden = false;
    overlay("tab-preview", true, { refocusPage: false });
  }, 500);
}
tabs.addEventListener("pointerenter", () => { if (state.ui?.tabPreviews) void fox.refreshTabPreview?.(); });

let dragId = null;
const TAB_DRAG_TYPE = "application/x-fox-tab";

function droppedOutside(event) {
  const { screenX: x, screenY: y } = event;
  return x < window.screenX || y < window.screenY || x > window.screenX + window.outerWidth || y > window.screenY + window.outerHeight;
}

// Tabs dragged from another Squelch window drop onto this window's tab strip.
tabs.addEventListener("dragover", event => {
  if (dragId || dragGroupId || !event.dataTransfer.types.includes(TAB_DRAG_TYPE)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
});
tabs.addEventListener("drop", event => {
  const id = event.dataTransfer.getData(TAB_DRAG_TYPE);
  if (!id || (state.tabs ?? []).some(tab => tab.id === id)) return;
  event.preventDefault();
  const items = [...tabs.querySelectorAll(".tab")];
  const after = items.filter(item => item.getBoundingClientRect()[document.body.classList.contains("vertical") ? "top" : "left"] < (document.body.classList.contains("vertical") ? event.clientY : event.clientX)).length;
  void fox.receiveTab?.(id, after);
});

function visibleTabs() {
  const workspace = state.activeWorkspace ?? "default";
  return (state.tabs ?? []).filter(tab => (tab.workspaceId ?? "default") === workspace);
}
let tabsStale = false;
let lastTabsSignature = "";

function tabsSignature(list) {
  return JSON.stringify([
    state.activeWorkspace ?? "default",
    state.activeTabId ?? null,
    Boolean(state.ui?.verticalTabs),
    Boolean(state.ui?.tabPreviews),
    state.split ? [state.split.left ?? null, state.split.right ?? null] : null,
    state.shortcuts?.["close-tab"] ?? "",
    state.shortcuts?.["mute-tab"] ?? "",
    (state.groups ?? []).map(group => [group.id, group.name ?? "", group.color ?? "", Boolean(group.collapsed)]),
    list.map(tab => [
      tab.id,
      tab.title ?? "",
      tab.filmName ?? "",
      tab.url ?? "",
      tab.favicon ?? "",
      Boolean(tab.loading),
      Boolean(tab.pinned),
      Boolean(tab.sleeping),
      Boolean(tab.unresponsive),
      Boolean(tab.audible),
      Boolean(tab.muted),
      tab.groupId ?? null,
      tab.autoRefresh ?? 0
    ])
  ]);
}

function clearDropMarks() {
  for (const element of tabs.querySelectorAll(".drop-before, .drop-after")) element.classList.remove("drop-before", "drop-after");
}

function dropSide(item, event, tab) {
  const rect = item.getBoundingClientRect();
  const alongY = document.body.classList.contains("vertical") && !tab.pinned;
  return alongY ? event.clientY > rect.top + rect.height / 2 : event.clientX > rect.left + rect.width / 2;
}

// The minutes left of a playing film change once a minute: only their text changes then, not the whole strip.
function renderTabMinutes(list) {
  for (const item of tabs.querySelectorAll(".tab")) {
    const tab = list.find(other => other.id === item.dataset.tabId);
    const left = Number.isInteger(tab?.minutesLeft) && !state.ui?.hideViewing ? formatLeft(tab.minutesLeft * 60) : "";
    let note = item.querySelector(".minutes");
    if ((note?.dataset.left ?? "") === left) continue;
    item.dataset.name ??= item.getAttribute("aria-label");
    item.setAttribute("aria-label", left ? `${item.dataset.name}, ${left}` : item.dataset.name);
    if (!left) { note.remove(); continue; }
    if (!note) {
      note = Object.assign(document.createElement("span"), { className: "minutes" });
      item.querySelector(".title").after(note);
    }
    note.dataset.left = note.title = left;
    note.textContent = tab.minutesLeft ? left.replace(/ left$/u, "") : "<1 min";
  }
}

function renderTabs() {
  // Re-rendering mid-drag would drop the element being dragged; catch up when the drag ends.
  if (dragId) {
    tabsStale = true;
    return;
  }
  const wasStale = tabsStale;
  tabsStale = false;
  const list = visibleTabs();
  const signature = tabsSignature(list);
  if (!wasStale && signature === lastTabsSignature) return renderTabMinutes(list);
  lastTabsSignature = signature;
  const focusedTab = document.activeElement?.closest(".tab");
  const focusedId = focusedTab?.dataset.tabId;
  const focusedControl = focusedTab && document.activeElement !== focusedTab ? document.activeElement.className : null;
  const previousIndex = focusedTab ? [...tabs.querySelectorAll(".tab")].indexOf(focusedTab) : -1;
  tabs.setAttribute("aria-orientation", state.ui?.verticalTabs ? "vertical" : "horizontal");
  tabs.replaceChildren();
  const groups = new Map((state.groups ?? []).map(group => [group.id, group]));
  let currentGroup = null;
  list.forEach((tab, index) => {
    const group = tab.groupId ? groups.get(tab.groupId) : null;
    if (group && group.id !== currentGroup) tabs.append(groupChip(group, list));
    currentGroup = group?.id ?? null;
    if (group?.collapsed) return;
    const item = document.createElement("div");
    const inSplit = state.split && (state.split.left === tab.id || state.split.right === tab.id);
    item.className = `tab${tab.id === state.activeTabId ? " active" : ""}${tab.pinned ? " pinned" : ""}${inSplit ? " split" : ""}${tab.sleeping ? " sleeping" : ""}${tab.unresponsive ? " unresponsive" : ""}${group ? " grouped" : ""}`;
    if (group) item.dataset.color = group.color;
    item.draggable = true;
    item.dataset.tabId = tab.id;
    item.tabIndex = tab.id === state.activeTabId ? 0 : -1;
    // The icons and dimming that show these are invisible to a screen reader, so the name says them.
    const states = [tab.pinned && "pinned", tab.sleeping && "sleeping", tab.muted ? "muted" : tab.audible && "playing sound", tab.unresponsive && "not responding"].filter(Boolean).join(", ");
    item.setAttribute("aria-label", `${tab.filmName || tab.title || tab.url || "New tab"}${states ? ` (${states})` : ""}`);
    item.setAttribute("role", "tab");
    item.setAttribute("aria-selected", String(tab.id === state.activeTabId));
    // With hover previews on, the preview card replaces the plain tooltip.
    if (!state.ui?.tabPreviews) item.title = `${tab.url ? `${tab.title}\n${tab.url}` : tab.title || "New tab"}${tab.sleeping ? "\nSleeping to save memory — wakes when you open it" : ""}${tab.unresponsive ? "\nNot responding" : ""}`;
    item.addEventListener("mouseenter", () => schedulePreview(tab, item));
    item.addEventListener("mouseleave", hidePreview);
    item.addEventListener("mousedown", hidePreview);
    const title = document.createElement("span");
    title.className = "title";
    // An unfinished film goes by its cleaned name; the tooltip or preview has the page's own title.
    title.textContent = tab.filmName || tab.title || tab.url || "New tab";
    const close = document.createElement("button");
    close.className = "close";
    close.tabIndex = -1;
    close.textContent = "×";
    setTooltip(close, "Close tab", "close-tab");
    close.addEventListener("click", event => {
      event.stopPropagation();
      fox.closeTab(tab.id);
    });
    item.addEventListener("click", () => fox.activateTab(tab.id));
    item.addEventListener("auxclick", event => { if (event.button === 1 && !tab.pinned) fox.closeTab(tab.id); });
    item.addEventListener("contextmenu", event => {
      event.preventDefault();
      fox.tabMenu?.(tab.id);
    });
    item.addEventListener("dragstart", event => {
      dragId = tab.id;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", tab.url || tab.title || "");
      event.dataTransfer.setData(TAB_DRAG_TYPE, tab.id);
      item.classList.add("dragging");
    });
    item.addEventListener("dragend", event => {
      // Dropped outside every Squelch window: the tab gets its own window there, like Chrome.
      if (dragId && event.dataTransfer.dropEffect === "none" && droppedOutside(event) && (list.length > 1 || (state.windowCount ?? 1) > 1)) {
        void fox.detachTab?.(dragId, event.screenX, event.screenY);
      }
      dragId = null;
      clearDropMarks();
      item.classList.remove("dragging");
      if (tabsStale) renderTabs();
    });
    item.addEventListener("dragover", event => {
      if (dragGroupId) {
        if (tab.pinned || tab.groupId === dragGroupId) return;
        event.preventDefault();
        clearDropMarks();
        item.classList.add("drop-before");
        return;
      }
      const dragged = list.find(other => other.id === dragId);
      if (!dragged || dragged.id === tab.id || dragged.pinned !== tab.pinned) return;
      event.preventDefault();
      clearDropMarks();
      item.classList.add(dropSide(item, event, tab) ? "drop-after" : "drop-before");
    });
    item.addEventListener("drop", event => {
      if (dragGroupId) {
        event.preventDefault();
        const strip = list.filter(other => !other.pinned && other.groupId !== dragGroupId);
        const target = strip.findIndex(other => other.id === tab.id);
        const groupId = dragGroupId;
        dragGroupId = null;
        clearDropMarks();
        if (target >= 0) void fox.moveGroup?.(groupId, target);
        return;
      }
      const from = list.findIndex(other => other.id === dragId);
      if (from < 0 || list[from].pinned !== tab.pinned) return;
      event.preventDefault();
      let to = index + (dropSide(item, event, tab) ? 1 : 0);
      if (from < to) to -= 1;
      const id = dragId;
      dragId = null;
      clearDropMarks();
      if (to !== from) fox.moveTab?.(id, to);
      else if (tabsStale) renderTabs();
    });
    // setTooltip also names the element, so put the states back into the name.
    if (tab.pinned) {
      const name = item.getAttribute("aria-label");
      setTooltip(item, tab.title || tab.url || "Pinned tab");
      item.setAttribute("aria-label", name);
    }
    // The bolt marks the tab you are on.
    if (tab.id === state.activeTabId) item.append(nowBolt());
    item.append(favicon(tab), title);
    if (tab.autoRefresh) {
      const refresh = document.createElement("span");
      refresh.className = "refresh";
      refresh.textContent = "↻";
      refresh.title = `Refreshes every ${tab.autoRefresh < 60 ? `${tab.autoRefresh} seconds` : `${Math.round(tab.autoRefresh / 60)} minutes`}`;
      refresh.setAttribute("role", "img");
      refresh.setAttribute("aria-label", refresh.title);
      item.append(refresh);
    }
    // One click on the speaker mutes the tab, like Firefox.
    if (tab.audible || tab.muted) {
      const sound = document.createElement("button");
      sound.type = "button";
      sound.className = "sound";
      sound.tabIndex = -1;
      sound.innerHTML = `<svg class="i" aria-hidden="true"><use href="#${tab.muted ? "i-muted" : "i-speaker"}"/></svg>`;
      setTooltip(sound, tab.muted ? "Unmute tab" : "Mute tab", "mute-tab");
      sound.setAttribute("aria-label", tab.muted ? "Unmute tab" : "Mute tab");
      sound.addEventListener("click", event => {
        event.stopPropagation();
        void fox.toggleMute?.(tab.id);
      });
      item.append(sound);
    }
    item.append(close);
    tabs.append(item);
  });
  renderTabMinutes(list);
  const rendered = [...tabs.querySelectorAll(".tab")];
  if (!rendered.some(item => item.tabIndex === 0) && rendered[0]) rendered[0].tabIndex = 0;
  if (focusedId) {
    const target = rendered.find(item => item.dataset.tabId === focusedId)
      ?? rendered[Math.min(previousIndex, rendered.length - 1)];
    if (target) rendered.forEach(item => { item.tabIndex = item === target ? 0 : -1; });
    const control = focusedControl && [...(target?.querySelectorAll("button") ?? [])].find(button => button.className === focusedControl);
    (control ?? target ?? $("#new-tab")).focus({ preventScroll: true });
  }
  tabs.querySelector(".tab.active")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

tabs.addEventListener("keydown", event => {
  const item = event.target.closest('[role="tab"]');
  if (!item || event.target !== item || event.ctrlKey || event.metaKey || event.altKey) return;
  const items = [...tabs.querySelectorAll('[role="tab"]')];
  const vertical = Boolean(state.ui?.verticalTabs);
  const step = event.key === (vertical ? "ArrowDown" : "ArrowRight") ? 1
    : event.key === (vertical ? "ArrowUp" : "ArrowLeft") ? -1 : 0;
  let target;
  if (step) target = items[(items.indexOf(item) + step + items.length) % items.length];
  else if (event.key === "Home") target = items[0];
  else if (event.key === "End") target = items.at(-1);
  if (target) {
    event.preventDefault();
    items.forEach(tab => { tab.tabIndex = tab === target ? 0 : -1; });
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    fox.activateTab(target.dataset.tabId);
  } else if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    fox.activateTab(item.dataset.tabId);
  } else if (event.key === "Delete") {
    event.preventDefault();
    fox.closeTab(item.dataset.tabId);
  } else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
    event.preventDefault();
    fox.tabMenu?.(item.dataset.tabId);
  }
});

/* Tab groups: a colored label before the group's tabs; click to collapse, right-click for options. */
let dragGroupId = null;
function groupChip(group, list) {
  const members = list.filter(tab => tab.groupId === group.id);
  const chip = document.createElement("div");
  chip.className = `tab-group${group.collapsed ? " collapsed" : ""}${group.name ? "" : " unnamed"}`;
  chip.dataset.color = group.color;
  chip.draggable = true;
  chip.setAttribute("role", "button");
  chip.setAttribute("aria-expanded", String(!group.collapsed));
  chip.textContent = group.name;
  if (group.collapsed) {
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = String(members.length);
    chip.append(count);
  }
  setTooltip(chip, `${group.name || "Unnamed group"} — ${members.length} tab${members.length === 1 ? "" : "s"}. Click to ${group.collapsed ? "expand" : "collapse"}, right-click for options`);
  chip.addEventListener("click", () => void fox.updateGroup?.(group.id, { collapsed: !group.collapsed }));
  chip.addEventListener("contextmenu", event => {
    event.preventDefault();
    void fox.groupMenu?.(group.id);
  });
  chip.addEventListener("dragstart", event => {
    dragGroupId = group.id;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", group.name || "group");
  });
  chip.addEventListener("dragend", () => {
    dragGroupId = null;
    clearDropMarks();
  });
  // Dropping a tab on the label adds it to the group.
  chip.addEventListener("dragover", event => {
    const dragged = list.find(tab => tab.id === dragId);
    if (!dragged || dragged.pinned || dragged.groupId === group.id) return;
    event.preventDefault();
    chip.classList.add("drop-into");
  });
  chip.addEventListener("dragleave", () => chip.classList.remove("drop-into"));
  chip.addEventListener("drop", event => {
    const id = dragId;
    if (!id) return;
    event.preventDefault();
    dragId = null;
    chip.classList.remove("drop-into");
    void fox.addToGroup?.(id, group.id);
  });
  return chip;
}

function promptGroup({ groupId, name }) {
  paletteInput.value = "";
  palettePrompt = { kind: "Group", action: "Name the group", placeholder: name ? `Rename “${name}”` : "Name this tab group (e.g. Research, Shopping)", submit: value => fox.updateGroup?.(groupId, { name: value }) };
  openPalette({ keepPrompt: true });
}
fox.onGroupPrompt?.(promptGroup);

/* What's playing: one place to pause, mute, or jump to any tab making sound */
const soundLayer = $("#sound-layer");
function renderSoundButton() {
  const list = state.sound ?? [];
  const button = $("#sound-button");
  button.hidden = !list.length;
  setTooltip(button, list.length === 1 ? `Playing: ${list[0].title}` : `${list.length} tabs playing`);
  if (!soundLayer.hidden) renderSoundPanel();
}
function renderSoundPanel() {
  const list = state.sound ?? [];
  $("#sound-list").replaceChildren(...(list.length ? list.map(entry => {
    const row = document.createElement("li");
    const icon = favicon({ ...entry, loading: false });
    const what = document.createElement("span");
    what.className = "what";
    what.title = "Go to this tab";
    what.append(Object.assign(document.createElement("strong"), { textContent: entry.title || entry.url }),
      Object.assign(document.createElement("small"), { textContent: `${hostOf(entry.url)}${entry.muted ? " · muted" : entry.paused ? " · paused" : ""}` }));
    what.addEventListener("click", () => { void fox.showSoundTab?.(entry.id); closeSound(); });
    const controls = document.createElement("span");
    controls.className = "controls";
    const play = actionButton(entry.paused ? "Play" : "Pause", () => void fox.playPause?.(entry.id), entry.paused ? "i-play" : "i-pause");
    const mute = actionButton(entry.muted ? "Unmute" : "Mute", () => void fox.toggleMute?.(entry.id), entry.muted ? "i-muted" : "i-speaker");
    controls.append(play, mute);
    row.append(icon, what, controls);
    return row;
  }) : [Object.assign(document.createElement("li"), { className: "empty", textContent: "Nothing is playing." })]));
}
function closeSound() {
  if (soundLayer.hidden) return;
  soundLayer.hidden = true;
  overlay("sound", false);
}
$("#sound-button").addEventListener("click", () => {
  if (!soundLayer.hidden) return closeSound();
  hideSuggestions();
  soundLayer.hidden = false;
  $("#sound-panel").style.top = `${Math.round($(".toolbar").getBoundingClientRect().bottom + 4)}px`;
  overlay("sound", true);
  renderSoundPanel();
});
soundLayer.addEventListener("mousedown", event => { if (event.target === soundLayer) closeSound(); });

/* Web panels bar and the open panel's header */
const PANEL_SUGGESTIONS = [
  ["WhatsApp", "https://web.whatsapp.com/"], ["Messenger", "https://www.messenger.com/"], ["Telegram", "https://web.telegram.org/"],
  ["Discord", "https://discord.com/app"], ["Spotify", "https://open.spotify.com/"], ["YouTube Music", "https://music.youtube.com/"],
  ["Gmail", "https://mail.google.com/"], ["Google Calendar", "https://calendar.google.com/"]
];
let panelTop = 0;
function positionPanelChrome(top) {
  panelTop = top;
  $("#panel-bar").style.top = `${top}px`;
  const header = $("#panel-header");
  if (state.activePanel && state.panelWidth) {
    const barWidth = $("#panel-bar").hidden ? 0 : $("#panel-bar").getBoundingClientRect().width;
    Object.assign(header.style, { top: `${top}px`, right: `${state.panelRight || barWidth}px`, width: `${state.panelWidth}px` });
  }
}
function renderPanels() {
  const panels = state.panels ?? [];
  const bar = $("#panel-bar");
  const wasHidden = bar.hidden;
  bar.hidden = !panels.length;
  $("#panel-buttons").replaceChildren(...panels.map(panel => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = panel.id === state.activePanel ? "active" : "";
    if (panel.favicon) {
      const image = Object.assign(document.createElement("img"), { src: panel.favicon, alt: "" });
      image.addEventListener("error", () => image.replaceWith(Object.assign(document.createElement("span"), { className: "letter", textContent: panel.title[0]?.toUpperCase() ?? "?" })), { once: true });
      button.append(image);
    } else button.append(Object.assign(document.createElement("span"), { className: "letter", textContent: panel.title[0]?.toUpperCase() ?? "?" }));
    setTooltip(button, `${panel.title} — click to ${panel.id === state.activePanel ? "close" : "open"}, right-click for options`, "toggle-panel");
    button.addEventListener("click", () => void fox.togglePanel?.(panel.id));
    button.addEventListener("contextmenu", event => { event.preventDefault(); void fox.panelMenu?.(panel.id); });
    return button;
  }));
  const active = panels.find(panel => panel.id === state.activePanel);
  $("#panel-header").hidden = !active;
  if (active) $("#panel-title").textContent = active.title;
  positionPanelChrome(panelTop);
  if (wasHidden !== bar.hidden) nextFrame(reportChrome);
}
function openPanelPicker() {
  const layer = $("#panel-picker-layer");
  layer.hidden = false;
  overlay("panels", true);
  const picker = $("#panel-picker");
  picker.style.top = `${Math.max(panelTop, 60) + 8}px`;
  const active = state.tabs?.find(tab => tab.id === state.activeTabId);
  const options = [...(active?.url?.startsWith("http") ? [[`This page (${hostOf(active.url)})`, active.url, active.title]] : []),
    ...PANEL_SUGGESTIONS.filter(([, url]) => !(state.panels ?? []).some(panel => hostOf(panel.url) === hostOf(url)))];
  $("#panel-suggestions").replaceChildren(...options.map(([label, url, title]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.append(Object.assign(document.createElement("span"), { className: "letter", textContent: label[0] }), document.createTextNode(label));
    button.addEventListener("click", () => void addPanelFrom(url, title ?? label));
    return button;
  }));
  $("#panel-url").value = "";
}
async function addPanelFrom(url, title) {
  const result = await fox.addPanel?.(url, title);
  if (result?.ok) closePanelPicker();
  else showToast(result?.error ?? "Couldn't add that panel");
}
function closePanelPicker() {
  if ($("#panel-picker-layer").hidden) return;
  $("#panel-picker-layer").hidden = true;
  overlay("panels", false);
}
$("#panel-add").addEventListener("click", openPanelPicker);
$("#panel-picker-layer").addEventListener("mousedown", event => { if (event.target.id === "panel-picker-layer") closePanelPicker(); });
$("#panel-custom").addEventListener("submit", event => {
  event.preventDefault();
  const value = $("#panel-url").value.trim();
  if (value) void addPanelFrom(value.includes("://") ? value : `https://${value}`);
});
$("#panel-back").addEventListener("click", () => void fox.panelNav?.("back"));
$("#panel-reload").addEventListener("click", () => void fox.panelNav?.("reload"));
$("#panel-close").addEventListener("click", () => void fox.panelNav?.("close"));
$("#panel-more").addEventListener("click", () => { if (state.activePanel) void fox.panelMenu?.(state.activePanel); });

/* The address shows its domain at full strength and the rest dimmed (as Firefox does), so a
   look-alike address like paypal.com.evil.example stands out. Editing shows the plain text. */
function renderAddressDisplay() {
  const form = $("#address-form");
  const display = $("#address-display");
  let url = null;
  try { url = !editingAddress && address.value ? new URL(address.value) : null; } catch { url = null; }
  if (url?.protocol === "file:") {
    // A file on this computer: its path, readable (C:/Users/... rather than file:///C:/Users/...).
    let path = url.pathname;
    try { path = decodeURIComponent(path); } catch { /* keep it encoded */ }
    display.replaceChildren(
      Object.assign(document.createElement("span"), { className: "host", textContent: "File" }),
      document.createTextNode(`  ${path.replace(/^\/(?=[a-z]:)/iu, "")}`)
    );
    form.classList.add("show-display");
    return;
  }
  if (!url || !/^https?:$/u.test(url.protocol)) {
    form.classList.remove("show-display");
    display.replaceChildren();
    return;
  }
  const hostStart = address.value.indexOf(url.host);
  display.replaceChildren(
    document.createTextNode(address.value.slice(0, hostStart)),
    Object.assign(document.createElement("span"), { className: "host", textContent: url.host }),
    document.createTextNode(address.value.slice(hostStart + url.host.length))
  );
  form.classList.add("show-display");
}

/* Extensions: pinned toolbar buttons (icon, badge, popup) and "Add to Squelch" on Chrome Web Store pages. */
let extensionActions = { activeTabId: -1, actions: [] };
let observedPartition = null;
let extensionKey = "";
const extensionIcons = new Map(); // "id|tab|stamp" -> data: URL

async function setExtensionIcon(image, { id, tabId, partition, stamp }) {
  const key = `${id}|${tabId}|${partition}|${stamp}`;
  if (!extensionIcons.has(key)) {
    if (extensionIcons.size > 200) extensionIcons.clear();
    extensionIcons.set(key, fox.extensionIcon?.(id, tabId, partition).catch(() => null));
  }
  const url = await extensionIcons.get(key);
  if (url && image.isConnected) image.src = url;
}

function rectOf(element) {
  const rect = element.getBoundingClientRect();
  return { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) };
}

async function refreshExtensionActions() {
  const partition = state.extensionPartition;
  if (!partition) return;
  try {
    extensionActions = (await fox.extensionState?.(partition)) ?? extensionActions;
  } catch {
    return;
  }
  extensionKey = "";
  renderExtensions();
}
fox.onExtensionsUpdate?.(() => { void refreshExtensionActions(); });

function renderExtensions() {
  const partition = state.extensionPartition;
  // Only once there is an extension (switched off counts too): until then the menu and the command bar have it.
  showToolbarButton($("#extensions-button"), !state.privateWindow && Boolean(state.extensionsInstalled || state.extensions?.length));
  setTooltip($("#extensions-button"), state.privateWindow ? "Extensions don't run in private windows" : "Extensions");
  $("#extension-add-button").hidden = !state.webStorePage;
  // Fact check sits with the reader button: on pages that look like articles.
  const current = (state.tabs ?? []).find(tab => tab.id === state.activeTabId);
  showToolbarButton($("#factcheck-button"), Boolean(state.factCheckReady && (current?.readable || current?.videoPage) && !state.privateWindow));
  setTooltip($("#factcheck-button"), current?.videoPage && !current?.readable
    ? "Fact-check this video — checks what's said (from its captions) against other sources"
    : "Fact-check this article — checks its main claims against other sources");
  setTooltip($("#extension-add-button"), "Add this extension to Squelch");
  if (partition && partition !== observedPartition) {
    observedPartition = partition;
    void fox.observeExtensions?.(partition);
    void refreshExtensionActions();
    return;
  }
  const pinned = partition ? (state.extensions ?? []).filter(item => item.pinned) : [];
  const key = JSON.stringify([partition, pinned, extensionActions]);
  if (key === extensionKey) return;
  extensionKey = key;
  const tabId = extensionActions.activeTabId ?? -1;
  $("#extension-actions").replaceChildren(...pinned.map(item => {
    const action = extensionActions.actions?.find(entry => entry.id === item.id);
    const perTab = action?.tabs?.[tabId] ?? {};
    const button = document.createElement("button");
    button.type = "button";
    button.className = "icon ext-action";
    const title = perTab.title ?? action?.title ?? item.name;
    setTooltip(button, title || item.name);
    const icon = document.createElement("img");
    icon.alt = "";
    void setExtensionIcon(icon, { id: item.id, tabId, partition, stamp: perTab.iconModified ?? action?.iconModified ?? 0 });
    button.append(icon);
    const text = perTab.text ?? action?.text;
    if (text) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = String(text).slice(0, 4);
      const color = perTab.color ?? action?.color;
      if (typeof color === "string") badge.style.background = color;
      button.append(badge);
    }
    const activate = eventType => fox.activateExtension?.(partition, { eventType, extensionId: item.id, tabId, anchorRect: rectOf(button), alignment: "bottom left" });
    button.addEventListener("click", () => { void activate("click"); });
    button.addEventListener("contextmenu", event => {
      event.preventDefault();
      void activate("contextmenu");
    });
    return button;
  }));
}

$("#factcheck-button").addEventListener("click", () => { void fox.runCommand?.("fact-check"); });
// The menu opens under its button, or under the right end of the address bar while the button is hidden.
function openExtensionsMenu() {
  const button = $("#extensions-button");
  let rect = rectOf(button.hidden ? $("#address-form") : button);
  if (button.hidden) rect = { ...rect, x: Math.max(0, rect.x + rect.width - 240), width: 240 };
  void fox.extensionsMenu?.({ x: rect.x, y: rect.y + rect.height, anchor: rect });
}
$("#extensions-button").addEventListener("click", openExtensionsMenu);
$("#extension-add-button").addEventListener("click", async () => {
  const active = (state.tabs ?? []).find(tab => tab.id === state.activeTabId);
  if (!active?.url) return;
  const button = $("#extension-add-button");
  button.disabled = true;
  try {
    await fox.installExtension?.(active.url);
  } finally {
    button.disabled = false;
  }
});

/* Address-bar overflow: fold secondary page actions into "Page tools" when the address field is narrow. */
const pageToolsButton = $("#page-tools-button");
const pageToolsLayer = $("#page-tools-layer");
const pageToolsMenu = $("#page-tools-menu");
const addressField = $(".address-field");
const OMNI_FOLD_BELOW = 280;
const OMNI_UNFOLD_ABOVE = 340;
const FOLDABLE_ACTIONS = [
  { id: "#zoom-badge", icon: "i-search", label: button => `Reset zoom (${button.textContent.trim() || "100%"})`, active: () => true, fallbackWidth: 48 },
  { id: "#translate-button", icon: "i-translate", label: button => button.getAttribute("aria-label") || "Translate this page", active: button => button.classList.contains("on"), fallbackWidth: 25 },
  { id: "#login-button", icon: "i-key", label: button => button.getAttribute("aria-label") || "Saved passwords", active: button => button.classList.contains("ready"), fallbackWidth: 25 },
  { id: "#reader-button", icon: "i-book", label: button => button.getAttribute("aria-label") || "Reader view", active: () => false, fallbackWidth: 25 },
  { id: "#boosts-button", icon: "i-paintbrush", label: button => button.getAttribute("aria-label") || "Customize this site", active: () => false, fallbackWidth: 25 }
];
const foldedWidths = new Map();
let omniFolded = false;
let overflowQueued = false;

function relevantFoldableActions() {
  return FOLDABLE_ACTIONS
    .map(spec => ({ spec, button: $(spec.id) }))
    .filter(({ button }) => button && !button.hidden);
}

function renderPageToolsMenu() {
  const relevant = relevantFoldableActions();
  if (!relevant.length) {
    closePageTools();
    return;
  }
  pageToolsMenu.replaceChildren(...relevant.map(({ spec, button }, index) => {
    const item = document.createElement("button");
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.tabIndex = index === 0 ? 0 : -1;
    item.dataset.action = spec.id.slice(1);
    if (spec.active(button)) item.classList.add("active");
    item.innerHTML = `<svg class="i" aria-hidden="true"><use href="#${spec.icon}"/></svg>`;
    const text = document.createElement("span");
    text.textContent = spec.label(button);
    item.append(text);
    item.addEventListener("click", () => {
      closePageTools({ restoreFocus: false });
      button.click();
    });
    return item;
  }));
}

function openPageTools() {
  if (pageToolsButton.hidden) return;
  const relevant = relevantFoldableActions();
  if (!relevant.length) return;
  hideSuggestions();
  renderPageToolsMenu();
  const rect = pageToolsButton.getBoundingClientRect();
  pageToolsMenu.style.top = `${Math.round(rect.bottom + 6)}px`;
  pageToolsMenu.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;
  pageToolsLayer.hidden = false;
  pageToolsButton.setAttribute("aria-expanded", "true");
  overlay("page-tools", true);
}

function closePageTools({ restoreFocus = true } = {}) {
  if (pageToolsLayer.hidden) return;
  pageToolsLayer.hidden = true;
  pageToolsButton.setAttribute("aria-expanded", "false");
  if (!restoreFocus) overlayFocus.delete("page-tools");
  overlay("page-tools", false, { refocusPage: restoreFocus });
}

function setOmniFolded(folded, relevant) {
  omniFolded = folded;
  for (const spec of FOLDABLE_ACTIONS) {
    const button = $(spec.id);
    if (!button) continue;
    const fold = folded && !button.hidden;
    button.classList.toggle("omni-folded", fold);
    if (fold) button.setAttribute("aria-hidden", "true");
    else button.removeAttribute("aria-hidden");
  }
  pageToolsButton.hidden = !(folded && relevant.length > 0);
  if (pageToolsButton.hidden) closePageTools();
  else if (!pageToolsLayer.hidden) renderPageToolsMenu();
}

function updateOmniOverflow() {
  overflowQueued = false;
  if (!addressField || !pageToolsButton) return;
  const fieldWidth = addressField.getBoundingClientRect().width;
  if (!fieldWidth) return;
  const relevant = relevantFoldableActions();
  if (!relevant.length) {
    setOmniFolded(false, relevant);
    return;
  }
  if (!omniFolded) {
    for (const { spec, button } of relevant) {
      const width = button.getBoundingClientRect().width;
      if (width > 0) foldedWidths.set(spec.id, width + 1);
    }
    setOmniFolded(fieldWidth < OMNI_FOLD_BELOW, relevant);
  } else {
    const toolsWidth = pageToolsButton.hidden ? 0 : (pageToolsButton.getBoundingClientRect().width + 1);
    const unfoldCost = relevant.reduce((sum, { spec }) => sum + (foldedWidths.get(spec.id) ?? spec.fallbackWidth), 0) - toolsWidth;
    const projectedUnfolded = fieldWidth - Math.max(0, unfoldCost);
    setOmniFolded(projectedUnfolded <= OMNI_UNFOLD_ABOVE, relevant);
  }
}

function queueOmniOverflow() {
  if (overflowQueued) return;
  overflowQueued = true;
  nextFrame(updateOmniOverflow);
}

setTooltip(pageToolsButton, "Page tools");
pageToolsButton.addEventListener("click", () => (pageToolsLayer.hidden ? openPageTools() : closePageTools()));
pageToolsButton.addEventListener("keydown", event => {
  if (event.key === "ArrowDown" && pageToolsLayer.hidden) {
    event.preventDefault();
    openPageTools();
  }
});
pageToolsLayer.addEventListener("mousedown", event => { if (event.target === pageToolsLayer) closePageTools(); });
pageToolsMenu.addEventListener("keydown", event => {
  const items = [...pageToolsMenu.querySelectorAll('[role="menuitem"]')];
  if (!items.length) return;
  const current = items.indexOf(document.activeElement);
  let next = -1;
  if (event.key === "ArrowDown") next = (current + 1) % items.length;
  else if (event.key === "ArrowUp") next = (current - 1 + items.length) % items.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = items.length - 1;
  if (next >= 0) {
    event.preventDefault();
    items.forEach((item, index) => { item.tabIndex = index === next ? 0 : -1; });
    items[next].focus({ preventScroll: true });
  }
});

const toolbarEl = $(".toolbar");
const addressFormEl = $("#address-form");
if (typeof ResizeObserver === "function") {
  const overflowObserver = new ResizeObserver(queueOmniOverflow);
  if (toolbarEl) overflowObserver.observe(toolbarEl);
  if (addressFormEl) overflowObserver.observe(addressFormEl);
}
if (toolbarEl) {
  new MutationObserver(records => {
    if (records.some(record => record.target !== pageToolsButton && !record.target.closest?.("#toast"))) {
      queueOmniOverflow();
    }
  }).observe(toolbarEl, { attributes: true, attributeFilter: ["hidden"], childList: true, subtree: true });
}

function renderToolbar(active) {
  boostsUi.render(active);
  if (!editingAddress) address.value = shownAddress(active);
  renderAddressDisplay();
  const secure = active?.url?.startsWith("https://");
  addressIcon.querySelector("use").setAttribute("href", secure ? "#i-lock" : "#i-search");
  addressIcon.classList.toggle("secure", Boolean(secure));
  $("#back").disabled = !active?.canGoBack;
  $("#forward").disabled = !active?.canGoForward;
  $("#reload").disabled = !active?.url;
  bookmarkToggle.classList.toggle("bookmarked", Boolean(active?.bookmarked));
  const shield = $("#shield");
  shield.hidden = !active?.blockingSite || typeof active.blocking !== "boolean";
  shield.classList.toggle("off", !active?.blocking);
  $("#shield-count").textContent = active?.blockedCount ? String(Math.min(active.blockedCount, 999)) : "";
  setTooltip(shield, `Page protections: ${active?.blockedCount ?? 0} requests blocked on ${active?.blockingSite ?? "this page"}`);
  mediaButton.hidden = !active?.mediaCount && !active?.videoSite;
  $("#media-count").textContent = active?.mediaCount > 1 ? String(active.mediaCount) : "";
  setTooltip(mediaButton, active?.mediaCount ? `Download video from this page (${active.mediaCount} found)` : "Download video");
  // Film mode: the button shows while the active tab has a video big enough to fill the window with.
  filmButton.hidden = !active?.film?.available && !active?.film?.active;
  filmButton.setAttribute("aria-pressed", String(Boolean(active?.film?.active)));
  setTooltip(filmButton, "Film mode: the video fills the window", "film-mode");
  // The badge shows when a tab differs from the default zoom chosen in Settings, not from 100%.
  const zoomed = Boolean(active?.zoom) && Math.abs(active.zoom - (state.defaultZoom ?? 1)) > 0.001;
  zoomBadge.hidden = !zoomed;
  zoomBadge.textContent = `${Math.round((active?.zoom ?? 1) * 100)}%`;
  setTooltip(zoomBadge, "Reset zoom", "zoom-reset");
  $("#address-form").classList.toggle("zoomed", zoomed);
  const readable = Boolean(active?.readable) && /^https?:/u.test(active?.url ?? "");
  $("#reader-button").hidden = !readable;
  $("#address-form").classList.toggle("reader", readable);
  setTooltip($("#reader-button"), "Reader view", "reader");
  setTooltip(bookmarkToggle, active?.bookmarked ? "Remove bookmark" : "Bookmark this page", "bookmark");
  bookmarkToggle.disabled = !active?.url;
  const logins = active?.logins ?? {};
  const loginButton = $("#login-button");
  loginButton.hidden = !(logins.saved > 0 || logins.signup);
  loginButton.classList.toggle("ready", Boolean(logins.saved > 0 && (logins.form || (logins.otp && logins.totp))));
  setTooltip(loginButton, logins.otp && logins.totp ? "Fill your two-factor code" : logins.saved ? `Fill a saved password (${logins.saved})` : "Suggest a strong password", "fill-login");
  renderLoginBar(active);
  renderPopupBar(active);
  renderTranslation(active);
  renderSoundButton();
  queueOmniOverflow();
}

/* Page translation: offered for pages in another language, done on this PC */
const translateBar = $("#translate-bar");
let translateLanguages = null;
let selectionResult = null;
const hiddenTranslateBars = new Set();
const shownTranslateBars = new Set();
let translateKey = "";

async function fillTargets(selected) {
  const select = $("#translate-target");
  if (!translateLanguages) {
    translateLanguages = await fox.translationLanguages?.().catch(() => []) ?? [];
  }
  if (select.options.length !== translateLanguages.length) {
    select.replaceChildren(...translateLanguages.map(({ code, name }) => Object.assign(document.createElement("option"), { value: code, textContent: name })));
  }
  select.value = selected;
}

function showTranslateBar(parts) {
  const wasHidden = translateBar.hidden;
  translateBar.hidden = !parts;
  if (parts) {
    const text = $("#translate-text");
    text.className = parts.result ? "result" : "";
    text.replaceChildren(...parts.text);
    const progress = $("#translate-progress");
    progress.hidden = parts.progress === undefined;
    progress.firstElementChild.style.width = `${Math.round((parts.progress ?? 0) * 100)}%`;
    $("#translate-target-label").hidden = !parts.target;
    if (parts.target) void fillTargets(parts.target);
    const primary = $("#translate-primary");
    primary.hidden = !parts.primary;
    primary.textContent = parts.primary ?? "";
    const secondary = $("#translate-secondary");
    secondary.hidden = !parts.secondary;
    secondary.textContent = parts.secondary ?? "";
    $("#translate-never-lang").hidden = !parts.neverLang;
    $("#translate-never-lang").textContent = parts.neverLang ?? "";
    $("#translate-never-site").hidden = !parts.neverSite;
    $("#translate-always-label").hidden = !parts.always;
    if (parts.always) {
      $("#translate-always").checked = parts.always.checked;
      $("#translate-always-label span").textContent = parts.always.label;
    }
  }
  if (wasHidden !== translateBar.hidden) nextFrame(reportChrome);
}

const strong = text => Object.assign(document.createElement("strong"), { textContent: text });
const plain = text => document.createTextNode(text);

function renderTranslation(active) {
  const t = active?.translation;
  const button = $("#translate-button");
  button.hidden = !t;
  button.classList.toggle("on", ["translating", "downloading", "done"].includes(t?.state));
  setTooltip(button, t?.state === "done" ? "Show original" : `Translate this page${t ? ` from ${t.fromName}` : ""}`, "translate");
  if (selectionResult) return renderSelectionResult();
  const key = JSON.stringify([active?.id, t?.state, t?.from, t?.to]);
  if (key !== translateKey) {
    translateKey = key;
    hiddenTranslateBars.delete(active?.id);
  }
  if (!t || hiddenTranslateBars.has(active.id)) return showTranslateBar(null);
  const always = { label: `Always translate ${t.fromName}`, checked: Boolean(t.always) };
  if (t.state === "offer" || (t.state === "available" && shownTranslateBars.has(active.id))) {
    showTranslateBar({
      text: [plain("This page is in "), strong(t.fromName), plain(".")], target: t.to, primary: "Translate",
      neverLang: `Never translate ${t.fromName}`, neverSite: true
    });
  } else if (t.state === "downloading") {
    const mb = Math.max(1, Math.round((t.pending ?? 0) / 1048576));
    showTranslateBar({
      text: [plain(`Getting the ${t.fromName} → ${t.toName} language pack (${mb} MB, one time only)…`)],
      progress: t.pending ? Math.min(1, (t.received ?? 0) / t.pending) : 0, secondary: "Cancel"
    });
  } else if (t.state === "translating") {
    showTranslateBar({
      text: [plain("Translating from "), strong(t.fromName), plain(" to "), strong(t.toName), plain(" on this PC…")],
      progress: t.total ? t.done / t.total : 0, secondary: "Show original"
    });
  } else if (t.state === "done") {
    showTranslateBar({
      text: [plain("Translated from "), strong(t.fromName), plain(" to "), strong(t.toName), plain(" — on this PC, nothing was sent online.")],
      secondary: "Show original", always
    });
  } else if (t.state === "error") {
    showTranslateBar({ text: [plain(`Translation didn't work: ${t.error ?? "unknown error"}`)], primary: "Try again" });
  } else showTranslateBar(null);
}

function renderSelectionResult() {
  const r = selectionResult;
  if (r.state === "working") showTranslateBar({ text: [plain(`Translating the selection from ${r.fromName} to ${r.toName}…`)] });
  else if (r.state === "error") showTranslateBar({ text: [plain(r.error)] });
  else showTranslateBar({ text: [strong(`${r.fromName} → ${r.toName}: `), plain(r.result)], result: true, secondary: "Copy" });
}

fox.onSelectionTranslation?.(result => {
  selectionResult = result;
  renderSelectionResult();
});

$("#translate-primary").addEventListener("click", () => {
  const active = activeTab();
  if (!active) return;
  shownTranslateBars.delete(active.id);
  void fox.translateAction?.(active.id, "translate", $("#translate-target").value || undefined);
});
$("#translate-secondary").addEventListener("click", () => {
  if (selectionResult) {
    void navigator.clipboard?.writeText(selectionResult.result ?? "");
    selectionResult = null;
    return renderTranslation(activeTab());
  }
  const active = activeTab();
  if (active) void fox.translateAction?.(active.id, "original");
});
$("#translate-never-lang").addEventListener("click", () => { const active = activeTab(); if (active) void fox.translateAction?.(active.id, "never-lang"); });
$("#translate-never-site").addEventListener("click", () => { const active = activeTab(); if (active) void fox.translateAction?.(active.id, "never-site"); });
$("#translate-always").addEventListener("change", () => { const active = activeTab(); if (active) void fox.translateAction?.(active.id, "always-lang"); });
$("#translate-close").addEventListener("click", () => {
  const active = activeTab();
  if (selectionResult) {
    selectionResult = null;
    return renderTranslation(active);
  }
  if (!active) return;
  shownTranslateBars.delete(active.id);
  if (active.translation?.state === "offer") void fox.translateAction?.(active.id, "dismiss");
  else {
    hiddenTranslateBars.add(active.id);
    renderTranslation(active);
  }
});
$("#translate-button").addEventListener("click", () => {
  const active = activeTab();
  const t = active?.translation;
  if (!t) return;
  hiddenTranslateBars.delete(active.id);
  if (t.state === "available") shownTranslateBars.add(active.id);
  translateKey = "";
  renderTranslation(active);
});

/* Password prompts: save or update after signing in, or use a generated password on sign-up */
let loginBarKey = "";
function renderLoginBar(active) {
  const bar = $("#login-bar");
  const offer = active?.loginOffer;
  const suggestion = active?.passwordSuggestion;
  const key = JSON.stringify([active?.id, offer, suggestion]);
  if (key === loginBarKey) return;
  loginBarKey = key;
  const wasHidden = bar.hidden;
  bar.hidden = !offer && !suggestion;
  const text = $("#login-text");
  const username = $("#login-username");
  const password = $("#login-password");
  if (offer) {
    const host = document.createElement("strong");
    host.textContent = hostOf(offer.origin);
    const update = offer.action === "update";
    const who = offer.username ? ` for ${offer.username}` : "";
    text.replaceChildren(document.createTextNode(update ? `Update the saved password${who} on ` : "Save password for "), host, document.createTextNode("?"));
    username.hidden = update;
    username.value = offer.username ?? "";
    username.placeholder = "Username (optional)";
    password.hidden = true;
    $("#login-primary").textContent = update ? "Update" : "Save";
    $("#login-never").hidden = update;
  } else if (suggestion) {
    text.textContent = "Use a strong password made by Squelch?";
    username.hidden = true;
    password.hidden = false;
    password.textContent = suggestion;
    $("#login-primary").textContent = "Use password";
    $("#login-never").hidden = true;
  }
  if (wasHidden !== bar.hidden) nextFrame(reportChrome);
}

/* Pop-up notice: one small bar per page load, after Squelch stops a pop-up or pop-under */
let popupBarKey = "";
function renderPopupBar(active) {
  const bar = $("#popup-bar");
  const notice = active?.popupNotice;
  const key = JSON.stringify([active?.id, notice]);
  if (key === popupBarKey) return;
  popupBarKey = key;
  const wasHidden = bar.hidden;
  bar.hidden = !notice;
  if (notice) {
    $("#popup-once").hidden = !notice.canOpen;
    $("#popup-always").textContent = `Always allow on ${notice.site || "this site"}`;
  }
  if (wasHidden !== bar.hidden) nextFrame(reportChrome);
}
function answerPopup(choice) {
  const active = activeTab();
  if (active) void fox.answerPopup?.(active.id, choice);
}
$("#popup-once").addEventListener("click", () => answerPopup("once"));
$("#popup-always").addEventListener("click", () => answerPopup("always"));
$("#popup-close").addEventListener("click", () => answerPopup("dismiss"));
$("#popup-bar").addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); answerPopup("dismiss"); } });

function activeTab() {
  return state.tabs?.find(tab => tab.id === state.activeTabId);
}

$("#login-primary").addEventListener("click", () => {
  const active = activeTab();
  if (active?.loginOffer) void fox.answerLogin?.(active.id, "save", $("#login-username").value);
  else if (active?.passwordSuggestion) void fox.useSuggestedPassword?.(active.id);
});
$("#login-never").addEventListener("click", () => {
  const active = activeTab();
  if (active) void fox.answerLogin?.(active.id, "never");
});
$("#login-close").addEventListener("click", () => {
  const active = activeTab();
  if (active?.loginOffer) void fox.answerLogin?.(active.id, "dismiss");
  else if (active) void fox.dismissSuggestedPassword?.(active.id);
});
$("#login-username").addEventListener("keydown", event => { if (event.key === "Enter") $("#login-primary").click(); });

function openLoginMenu() {
  const button = $("#login-button");
  const folded = button.classList.contains("omni-folded") && !pageToolsButton.hidden;
  const anchor = button.hidden ? $("#address-form") : folded ? pageToolsButton : button;
  const rect = anchor.getBoundingClientRect();
  void fox.loginMenu?.(button.hidden ? rect.right - 220 : rect.left, rect.bottom);
}
$("#login-button").addEventListener("click", openLoginMenu);

// Bookmarks bar: always, only on the new tab page (Chrome's default), or never. An empty bar never shows.
function bookmarksBarVisible() {
  const mode = state.ui?.bookmarksBar ?? "newtab";
  const hasContent = (state.bookmarks ?? []).length > 0 || (state.savedGroups ?? []).length > 0;
  if (mode === "never" || !hasContent) return false;
  if (mode === "always") return true;
  return !state.tabs?.find(tab => tab.id === state.activeTabId)?.url;
}

let lastBookmarksSignature = "";
function bookmarksSignature() {
  return JSON.stringify([
    (state.bookmarks ?? []).length > 0,
    (state.savedGroups ?? []).map(saved => [saved.id ?? null, saved.name ?? "", saved.color ?? "", saved.count ?? 0]),
    (state.bookmarkBar ?? state.bookmarks ?? []).map(entry => entry.type === "folder"
      ? ["folder", entry.title ?? "", entry.folder ?? ""]
      : ["bookmark", entry.title ?? "", entry.url ?? ""])
  ]);
}

function renderBookmarks() {
  const wasHidden = bookmarkBar.hidden;
  bookmarkBar.hidden = !bookmarksBarVisible();
  if (wasHidden !== bookmarkBar.hidden) nextFrame(reportChrome);
  const signature = bookmarksSignature();
  if (signature === lastBookmarksSignature) return;
  lastBookmarksSignature = signature;
  bookmarkBar.replaceChildren();
  bookmarkBar.classList.toggle("empty", !(state.bookmarks ?? []).length && !(state.savedGroups ?? []).length);
  const folderMenu = (button, folder) => {
    const rect = button.getBoundingClientRect();
    void fox.openBookmarkFolder?.(folder, rect.left, rect.bottom);
  };
  for (const saved of state.savedGroups ?? []) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "saved-group";
    chip.dataset.color = saved.color;
    chip.textContent = saved.name || "Saved group";
    chip.title = `Reopen “${saved.name || "Saved group"}” (${saved.count} tab${saved.count === 1 ? "" : "s"}) — right-click for options`;
    chip.addEventListener("click", () => void fox.openSavedGroup?.(saved.id));
    chip.addEventListener("contextmenu", event => { event.preventDefault(); void fox.savedGroupMenu?.(saved.id); });
    bookmarkBar.append(chip);
  }
  for (const entry of state.bookmarkBar ?? state.bookmarks ?? []) {
    const button = document.createElement("button");
    button.type = "button";
    if (entry.type === "folder") {
      button.className = "bookmark-folder";
      button.textContent = entry.title;
      button.title = `${entry.title} folder`;
      button.addEventListener("click", () => folderMenu(button, entry.folder));
    } else {
      button.textContent = entry.title || hostOf(entry.url);
      button.title = entry.url;
      button.addEventListener("click", () => fox.openBookmark(entry.url));
    }
    bookmarkBar.append(button);
  }
  if ((state.bookmarks ?? []).length) {
    const all = document.createElement("button");
    all.type = "button";
    all.className = "bookmark-all";
    all.textContent = "All bookmarks";
    all.title = "All bookmarks — right-click for the manager";
    all.addEventListener("click", () => folderMenu(all, ""));
    all.addEventListener("contextmenu", event => { event.preventDefault(); void fox.openBookmarks?.(); });
    bookmarkBar.append(all);
  }
}

function showBookmarkSaved(id) {
  toastBox.replaceChildren(document.createTextNode("Bookmark added "));
  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = "toast-action";
  edit.textContent = "Edit";
  edit.addEventListener("click", () => { void fox.openBookmarks?.({ id }); toastBox.classList.remove("show", "actionable"); });
  toastBox.append(edit);
  revealToast("show", "actionable");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBox.classList.remove("show", "actionable"), 5000);
}

let lastChrome = "";
/* Auto-hide toolbars (Zen-style compact mode): the page fills the window except a thin strip; pointing
   at the strip (or using the keyboard in the toolbar) shows the tabs and toolbar over the page until
   the pointer moves away. Any info bar (a permission request, find, translate...) turns it off while
   it shows, so the page never hides a question. */
const AUTOHIDE_EDGE = 6;
const autohideEdge = $("#autohide-edge");
let autohideRevealed = false;
let autohideTimer = 0;
const INFO_BARS = ["#permission-bar", "#popup-bar", "#debugger-bar", "#login-bar", "#translate-bar", "#find-bar"];
function autoHideActive() {
  return Boolean(state.ui?.autoHideToolbars) && !INFO_BARS.some(selector => $(selector) && !$(selector).hidden);
}
function setAutohideRevealed(on) {
  clearTimeout(autohideTimer);
  if (autohideRevealed === on) return;
  autohideRevealed = on;
  document.body.classList.toggle("autohide-revealed", on);
  overlay("autohide", on, { refocusPage: false, keepFocus: true });
}
function chromeBounds() {
  const vertical = document.body.classList.contains("vertical");
  const parts = ["#tabbar", ".toolbar", "#bookmark-bar"].map(selector => $(selector)).filter(element => element && !element.hidden);
  const rects = parts.map(element => element.getBoundingClientRect());
  return {
    right: vertical ? Math.max(...rects.map(rect => rect.right)) : Infinity,
    bottom: Math.max(...rects.map(rect => rect.bottom))
  };
}
// Anything open from the toolbar (a menu, the suggestions, a panel) keeps it shown.
// Only real keyboard focus counts: after a click into the page, the address bar is still the
// activeElement here, but this document no longer has the keyboard.
const autohideHeld = () => [...openOverlays].some(name => name !== "autohide")
  || (document.hasFocus() && Boolean(document.activeElement?.closest?.(".toolbar, #tabbar")));
function updateAutohide() {
  const active = autoHideActive();
  autohideEdge.hidden = !active;
  if (!active) setAutohideRevealed(false);
}
autohideEdge.addEventListener("mouseenter", () => {
  clearTimeout(autohideTimer);
  autohideTimer = setTimeout(() => { if (autoHideActive()) setAutohideRevealed(true); }, 80);
});
autohideEdge.addEventListener("mouseleave", () => { if (!autohideRevealed) clearTimeout(autohideTimer); });
document.addEventListener("mousemove", event => {
  if (!autohideRevealed) return;
  const bounds = chromeBounds();
  const away = event.clientY > bounds.bottom + 16 || (document.body.classList.contains("vertical") && event.clientX > bounds.right + 16 && event.clientY > bounds.bottom + 16);
  if (!away || autohideHeld()) { clearTimeout(autohideTimer); return; }
  clearTimeout(autohideTimer);
  autohideTimer = setTimeout(() => { if (!autohideHeld()) setAutohideRevealed(false); }, 350);
});
document.documentElement.addEventListener("mouseleave", () => {
  if (autohideRevealed && !autohideHeld()) autohideTimer = setTimeout(() => setAutohideRevealed(false), 350);
});
// Keyboard: Ctrl+L, Ctrl+T and friends put the cursor in the toolbar, which shows it; leaving hides it.
document.addEventListener("focusin", event => {
  if (autoHideActive() && event.target.closest?.(".toolbar, #tabbar")) setAutohideRevealed(true);
});
// Clicking into the page moves the keyboard to it.
window.addEventListener("blur", () => {
  if (autohideRevealed && !autohideHeld() && !autohideEdge.matches(":hover")) autohideTimer = setTimeout(() => setAutohideRevealed(false), 200);
});
document.addEventListener("focusout", () => {
  setTimeout(() => { if (autohideRevealed && !autohideHeld() && !autohideEdge.matches(":hover")) setAutohideRevealed(false); }, 0);
});

let lastAutoHidePref = false;
function reportChrome() {
  updateAutohide();
  const vertical = document.body.classList.contains("vertical");
  const bottom = Math.max(...[".toolbar", "#bookmark-bar", "#permission-bar", "#popup-bar", "#debugger-bar", "#login-bar", "#translate-bar", "#find-bar", "#tabbar"]
    .map(selector => $(selector))
    .filter(element => element && !element.hidden && !(vertical && element.id === "tabbar"))
    .map(element => element.getBoundingClientRect().bottom));
  const chrome = {
    caption: Math.ceil((vertical ? $(".toolbar") : $("#tabbar")).getBoundingClientRect().height),
    top: Math.ceil(bottom), left: vertical ? Math.ceil($("#tabbar").getBoundingClientRect().width) : 0,
    right: $("#panel-bar").hidden ? 0 : Math.ceil($("#panel-bar").getBoundingClientRect().width)
  };
  if (autoHideActive()) {
    chrome.top = AUTOHIDE_EDGE;
    if (vertical) chrome.left = AUTOHIDE_EDGE;
  }
  positionPanelChrome(chrome.top);
  const key = `${chrome.top}:${chrome.left}:${chrome.right}`;
  if (key === lastChrome) return;
  lastChrome = key;
  fox.setChrome?.(chrome);
}

let lastActiveTabId = null;
function render(next) {
  state = { ...state, ...next };
  peekUi.render(state.peek);
  if (state.activeTabId !== lastActiveTabId) {
    lastActiveTabId = state.activeTabId;
    closeFind();
  }
  document.body.classList.toggle("vertical", Boolean(state.ui?.verticalTabs));
  document.body.classList.toggle("horizontal", !state.ui?.verticalTabs);
  const active = state.tabs?.find(tab => tab.id === state.activeTabId);
  renderTabs();
  renderFrozen(active);
  renderToolbar(active);
  shieldPopover.update(active);
  if ($("#shield-layer")?.hidden || active?.id !== shieldClearState.id || (active?.url ?? "") !== shieldClearState.url) {
    resetShieldClear(active);
  }
  renderFocus();
  renderExtensions(active);
  renderBookmarks();
  renderPanels();
  document.body.classList.toggle("comfortable", state.ui?.density === "comfortable");
  document.body.classList.toggle("sidebar-collapsed", Boolean(state.ui?.verticalTabs && state.ui?.sidebarCollapsed));
  if (Boolean(state.ui?.autoHideToolbars) !== lastAutoHidePref) {
    lastAutoHidePref = Boolean(state.ui?.autoHideToolbars);
    nextFrame(reportChrome);
  }
  setTooltip($("#sidebar-collapse"), state.ui?.sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar to icons", "toggle-sidebar");
  const inPrivate = state.activeWorkspace === "private";
  document.body.classList.toggle("private", inPrivate);
  const workspace = inPrivate ? { name: "Private" } : (state.workspaces ?? []).find(item => item.id === (state.activeWorkspace ?? "default"));
  $("#workspace-name").textContent = workspace?.name ?? "Personal";
  $("#workspace-button use").setAttribute("href", inPrivate ? "#i-mask" : "#i-layers");
  address.placeholder = inPrivate ? "Search privately or enter address" : "Search or enter address";
  setTooltip($("#workspace-button"), inPrivate
    ? "Private browsing — history, cookies, and site data are forgotten when you close these tabs"
    : `Workspace: ${workspace?.name ?? "Personal"} — switch, create, or rename`, inPrivate ? undefined : "workspace");
  $("#brand-wrap").classList.toggle("update-ready", Boolean(state.update?.ready));
  setTooltip($("#brand"), state.update?.ready
    ? "Update ready — choose Restart to update, or it installs when you close Squelch"
    : "Squelch menu — history, downloads, bookmarks, zoom, settings", "app-menu");
  $("#split-button").hidden = !state.split;
  setTooltip($("#split-button"), "Exit split view");
  if (!palette.hidden) renderPalette({ keepChoice: true });
  nextFrame(reportChrome);
}

/* Toasts */
let toastTimer;
// A toast is drawn by a small view of its own below the toolbar, over the page's top-right corner,
// so it never covers the tabs, the address bar or a toolbar button. #toast here stays the toast itself
// (its text, its buttons and the screen-reader announcement); the view draws a copy, and clicks and
// hovers on the copy come back to these buttons.
function revealToast(...classes) {
  toastBox.classList.add(...classes);
}
let toastMirrorQueued = false;
function mirrorToast() {
  toastMirrorQueued = false;
  if (!toastBox.classList.contains("show") || !toastBox.textContent.trim()) return void fox.showToast?.(null);
  const parts = [];
  const walk = node => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) parts.push({ text: child.textContent });
      else if (child.tagName === "BUTTON") parts.push({ text: child.textContent, button: true, disabled: child.disabled });
      else walk(child);
    }
  };
  walk(toastBox);
  const style = getComputedStyle(toastBox);
  fox.showToast?.({
    parts,
    focused: [...toastBox.querySelectorAll("button")].indexOf(document.activeElement),
    style: { background: style.backgroundColor, color: style.color, font: style.fontFamily }
  });
}
function queueToastMirror() {
  if (toastMirrorQueued) return;
  toastMirrorQueued = true;
  queueMicrotask(mirrorToast);
}
new MutationObserver(queueToastMirror).observe(toastBox, { attributes: true, attributeFilter: ["class", "disabled"], childList: true, subtree: true, characterData: true });
toastBox.addEventListener("focusin", queueToastMirror);
toastBox.addEventListener("focusout", queueToastMirror);
fox.onToastEvent?.(event => {
  if (event?.type === "click") toastBox.querySelectorAll("button")[event.index]?.click();
  else if (event?.type === "hover") toastBox.dispatchEvent(new MouseEvent(event.inside ? "mouseenter" : "mouseleave"));
});
function showToast(message) {
  // A starting download doesn't get a toast over the toolbar buttons (that blocked them while
  // several downloads ran): the downloads button pulses, and its ring shows the progress.
  if (/^Downloading /u.test(String(message))) {
    downloadsButton.classList.remove("pulse");
    void downloadsButton.offsetWidth;
    downloadsButton.classList.add("pulse");
    setTimeout(() => downloadsButton.classList.remove("pulse"), 1200);
    return;
  }
  toastBox.classList.remove("actionable");
  toastBox.textContent = message;
  revealToast("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBox.classList.remove("show"), 1600);
}

/* A page that stopped responding: its tab is marked, and while it's the tab on screen a notice offers
   to reload it. A page hanging in the background never interrupts. "Wait" hides the notice until the
   page recovers and hangs again. */
const frozenWaiting = new Set();
let frozenNotice = null;
function renderFrozen(active) {
  for (const id of frozenWaiting) if (!state.tabs?.some(tab => tab.id === id && tab.unresponsive)) frozenWaiting.delete(id);
  const frozen = active?.unresponsive && !frozenWaiting.has(active.id) ? active : null;
  if (frozenNotice && frozenNotice.tabId === frozen?.id && toastBox.contains(frozenNotice.node)) return;
  if (frozenNotice && toastBox.contains(frozenNotice.node)) {
    toastBox.classList.remove("show", "actionable");
    toastBox.replaceChildren();
  }
  frozenNotice = null;
  if (!frozen) return;
  clearTimeout(toastTimer);
  const node = Object.assign(document.createElement("span"), { textContent: `“${frozen.title || hostOf(frozen.url) || "This page"}” isn't responding` });
  toastBox.replaceChildren(node);
  for (const [label, run] of [["Reload", () => fox.reload(frozen.id)], ["Wait", () => frozenWaiting.add(frozen.id)]]) {
    const button = Object.assign(document.createElement("button"), { type: "button", className: "toast-action", textContent: label });
    button.addEventListener("click", () => {
      run();
      toastBox.classList.remove("show", "actionable");
      toastBox.replaceChildren();
      frozenNotice = null;
    });
    toastBox.append(button);
  }
  frozenNotice = { tabId: frozen.id, node };
  revealToast("show", "actionable");
}

/* Focus sessions */
let lastFocusCompletion = null;
let focusTimer = null;
let lastFocusSignature = "";
function renderFocus() {
  const session = state.focus;
  const now = Date.now();
  const active = Boolean(session?.running && now < session.endAt);
  if (active && !focusTimer) focusTimer = setInterval(renderFocus, 1000);
  else if (!active && focusTimer) {
    clearInterval(focusTimer);
    focusTimer = null;
  }
  const left = active ? Math.max(1, Math.ceil((session.endAt - now) / 60000)) : 0;
  const progress = active ? Math.max(0, Math.min(100, (1 - (session.endAt - now) / (session.minutes * 60000)) * 100)) : 0;
  const shortcut = state.shortcuts?.["focus-menu"] ?? "";
  const signature = active
    ? `1:${session.kind}:${left}:${progress}:${shortcut}`
    : `0:${shortcut}`;
  if (signature !== lastFocusSignature) {
    lastFocusSignature = signature;
    const button = $("#focus-button");
    button.classList.toggle("running", active);
    showToolbarButton(button, active);
    const text = $("#focus-minutes");
    text.hidden = !active;
    text.textContent = left + "m";
    $("#focus-ring").setAttribute("stroke-dasharray", progress + " 100");
    setTooltip(button, active ? (session.kind === "break" ? "Break" : "Focus") + ": " + left + " min left" : "Focus sessions", "focus-menu");
  }
  const done = session?.completion;
  if (done && done.id !== lastFocusCompletion) {
    lastFocusCompletion = done.id;
    showFocusCompletion(done);
  }
}
function showFocusCompletion(done) {
  clearTimeout(toastTimer);
  toastBox.replaceChildren();
  const message = document.createElement("span");
  message.textContent = done.kind === "break" ? "Break complete. Ready when you are." : "Focus session done: " + done.minutes + " min, " + done.held + " distractions held off";
  toastBox.append(message);
  for (const [label, command] of [["Take a 5 min break", "focus-break"], ["Start another", "focus-start-" + (done.kind === "focus" ? done.minutes : 25)]]) {
    const button = Object.assign(document.createElement("button"), { type: "button", className: "toast-action", textContent: label });
    button.addEventListener("click", () => { fox.focusCommand(command); toastBox.classList.remove("show"); });
    toastBox.append(button);
  }
  const dismiss = Object.assign(document.createElement("button"), { type: "button", className: "toast-action", textContent: "Dismiss" });
  dismiss.addEventListener("click", () => { toastBox.classList.remove("show"); ($("#focus-button").hidden ? $("#bookmark-toggle") : $("#focus-button")).focus(); });
  toastBox.append(dismiss);
  revealToast("actionable", "show");
  // Keep the actions reachable while a keyboard user is choosing one.
  toastTimer = setTimeout(() => { if (!toastBox.contains(document.activeElement)) toastBox.classList.remove("show"); }, 20000);
}
$("#focus-button").addEventListener("click", () => fox.focusCommand("focus-menu"));

/* Command bar */
// [label, name, run, search-only words]. The three focus lengths share one "Focus session" row
// (see commandRows), so they are not listed here.
const COMMANDS = [
  ["End focus session", "focus-end", () => fox.focusCommand("focus-end")],
  ["New tab", "new-tab", () => fox.createTab()],
  ["Reopen closed tab", "reopen-tab", () => fox.runCommand?.("reopen-tab")],
  ["Copy page link", "copy-url", () => fox.runCommand?.("copy-url")],
  ["Film mode (the video fills the window)", "film-mode", () => fox.runCommand?.("film-mode"), ["fullscreen video theater cinema movie"]],
  ["Customize this site", "customize-site", () => boostsUi.open()],
  ["Bookmark this page", "bookmark", () => fox.runCommand?.("bookmark")],
  ["Toggle vertical tabs", "toggle-vertical-tabs", () => fox.runCommand?.("toggle-vertical-tabs")],
  ["Toggle auto-hide toolbars", "toggle-autohide", () => fox.runCommand?.("toggle-autohide")],
  ["Toggle bookmarks bar", "toggle-bookmarks-bar", () => fox.runCommand?.("toggle-bookmarks-bar")],
  ["Bookmarks manager", "bookmarks-manager", () => fox.openBookmarks?.()],
  ["Privacy report", "privacy-report", () => fox.runCommand?.("privacy-report")],
  ["History", "history", () => fox.runCommand?.("history")],
  ["Archived tabs", "archived-tabs", () => fox.runCommand?.("archived-tabs")],
  ["Tidy tabs now", "tidy-tabs", () => fox.runCommand?.("tidy-tabs")],
  ["Add this tab to a new group", "group-tab", () => fox.runCommand?.("group-tab")],
  ["Translate this page", "translate", () => fox.runCommand?.("translate")],
  ["Take a screenshot", "screenshot", () => fox.runCommand?.("screenshot")],
  ["Mute or unmute this tab", "mute-tab", () => fox.runCommand?.("mute-tab")],
  ["Silence all tabs", "silence-tabs", () => void silenceTabs({ force: true }), ["pause mute quiet sound stop media"]],
  ["New window", "new-window", () => fox.runCommand?.("new-window")],
  ["New private window", "private", () => fox.runCommand?.("private")],
  ["Move this tab to a new window", "move-to-new-window", () => fox.runCommand?.("move-to-new-window")],
  ["Close window", "close-window", () => fox.runCommand?.("close-window")],
  ["Restart to update Squelch", "restart-to-update", () => fox.runCommand?.("restart-to-update")],
  ["Fact-check this page", "fact-check", () => fox.runCommand?.("fact-check")],
  ["Add this page to the reading list", "reading-list-add", () => fox.runCommand?.("reading-list-add")],
  ["Reading list", "app-menu", () => fox.runCommand?.("app-menu")],
  ["Extensions", "extensions", () => openExtensionsMenu()],
  ["Manage extensions", "manage-extensions", () => fox.openSettings?.("extensions")],
  ["Search bookmarks", "search-bookmarks", () => {
    closePalette();
    address.focus();
    address.value = "@bookmarks ";
    void updateSuggestions();
  }],
  ["Add a web panel (WhatsApp, Messenger, Spotify…)", "add-panel", () => fox.runCommand?.("add-panel")],
  ["Show or hide the web panel", "toggle-panel", () => fox.runCommand?.("toggle-panel")],
  ["Close private windows", "close-private", () => fox.runCommand?.("close-private")],
  ["Clear browsing data", "clear-data", () => fox.runCommand?.("clear-data")],
  ["Fill saved password", "fill-login", () => fox.runCommand?.("fill-login")],
  ["Manage passwords", "manage-passwords", () => fox.openSettings?.()],
  ["Import bookmarks and history from Chrome or Edge", "import-bookmarks", () => fox.openBookmarks?.({ import: true })],
  ["Find in page", "find", () => openFind()],
  ["Show downloads", "downloads", () => openDownloads()],
  ["Open download manager", "download-manager", () => fox.openDownloadManager?.()],
  ["Download all links on this page", "download-links", () => fox.collectLinks?.(state.activeTabId)],
  ["Download video from this page", "media", () => void openMedia()],
  ["Reader view", "reader", () => fox.runCommand?.("reader")],
  ["Sleep other tabs (free memory)", "sleep-others", () => fox.runCommand?.("sleep-others")],
  ["Picture in picture", "picture-in-picture", () => fox.runCommand?.("picture-in-picture")],
  ["Pin or unpin this tab", "pin", () => {
    const active = state.tabs?.find(tab => tab.id === state.activeTabId);
    if (active) fox.runCommand?.(active.pinned ? "unpin-tab" : "pin-tab");
  }],
  ["Zoom in", "zoom-in", () => fox.runCommand?.("zoom-in")],
  ["Zoom out", "zoom-out", () => fox.runCommand?.("zoom-out")],
  ["Reset zoom", "zoom-reset", () => fox.runCommand?.("zoom-reset")],
  ["Reload page", "reload", () => fox.reload(state.activeTabId)],
  ["Go back", "back", () => fox.goBack(state.activeTabId)],
  ["Go forward", "forward", () => fox.goForward(state.activeTabId)],
  ["Close tab", "close-tab", () => fox.closeTab(state.activeTabId)],
  ["Show QR code for this page (open it on your phone)", "qr-code", () => fox.runCommand?.("qr-code")],
  ["Open settings", "settings", () => fox.openSettings()]
];
let paletteItems = [];
let selected = 0;

const matches = matchesQuery;

// The command bar opens on what was used last. The list stays in this page's own storage.
const RECENTS_KEY = "squelch.palette.recents";
const FOCUS_LENGTH_KEY = "squelch.palette.focusMinutes";
function readStored(key) {
  try { return JSON.parse(window.localStorage.getItem(key)); } catch { return null; }
}
function writeStored(key, value) {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* Storage can be unavailable; the list just starts over next time. */ }
}
let paletteRecents = cleanRecents(readStored(RECENTS_KEY));
let focusChoice = focusChoiceIndex(readStored(FOCUS_LENGTH_KEY));
const focusRunning = () => Boolean(state.focus?.running && Date.now() < state.focus.endAt);

// Command rows. Ranked when something is typed; otherwise the recent commands first, then the rest
// without the ones that only repeat a standard key (still found by searching for them).
function commandRows(query) {
  const entries = COMMANDS.filter(([, name]) => {
    if (name === "customize-site") return /^https?:\/\//u.test(state.tabs?.find(tab => tab.id === state.activeTabId)?.url ?? "");
    return name !== "focus-end" || focusRunning();
  }).map(([label, name, run, keywords]) => ({ label, name, run, keywords }));
  // One row for all three session lengths; Left and Right choose the length.
  entries.unshift({ label: "Focus session", name: FOCUS_COMMAND, keywords: ["start focus session pomodoro minutes timer"], choices: FOCUS_MINUTES });
  const toItem = entry => ({
    kind: "Action", command: entry.name, label: entry.label, keys: state.shortcuts?.[entry.name === FOCUS_COMMAND ? "focus-menu" : entry.name],
    ...(entry.choices ? { choices: entry.choices, run: () => fox.focusCommand(`focus-start-${FOCUS_MINUTES[focusChoice]}`) } : { run: entry.run })
  });
  if (query) return rankCommands(entries, query, paletteRecents).map(toItem);
  const byName = new Map(entries.map(entry => [entry.name, entry]));
  return emptyQueryOrder([...byName.keys()], paletteRecents).map(name => toItem(byName.get(name)));
}

let palettePrompt = null;

// Unfinished films, asked for each time the bar opens and dropped when it closes. The main process sends
// none to a private window or while viewing details are hidden; both are checked again here because either
// can change while the bar is open.
let paletteFilms = [];
let filmRequest = 0;
async function loadPaletteFilms() {
  const request = ++filmRequest;
  let films = null;
  try { films = await fox.listFilms?.(); } catch { /* The bar works without them. */ }
  if (request !== filmRequest || palette.hidden || !Array.isArray(films) || !films.length) return;
  paletteFilms = films;
  renderPalette({ keepChoice: true });
}
function listedFilms(query) {
  const hidden = state.ui?.hideViewing || state.ui?.resumeVideos === false || state.privateWindow || state.activeWorkspace === "private";
  return filmRows({ films: hidden ? [] : paletteFilms, tabs: state.tabs, activeTabId: state.activeTabId, query });
}

// Hiding viewing details also covers a film's tab, bookmark and archived tab: the bar names only the site,
// and is searched only by it.
function barNames() {
  const films = new Set(state.hiddenFilms ?? []);
  return item => {
    if (!films.size || !item.url || !films.has(progressKey(item.url))) return { title: item.title, url: item.url, detail: hostOf(item.url) };
    const host = hostOf(item.url);
    return { title: host, url: host, detail: "Viewing details hidden" };
  };
}

function buildPaletteItems(query) {
  const items = [];
  const named = barNames();
  if (palettePrompt) {
    // Held here because choosing an item closes the palette, which clears the prompt.
    const prompt = palettePrompt;
    if (query) items.push({ kind: prompt.kind, label: `${prompt.action} “${query}”`, run: () => prompt.submit(query) });
    return items;
  }
  const films = listedFilms(query);
  const filmItems = films.rows.map(film => ({ kind: "Film", group: filmHeading(query), id: film.key, label: film.title, film, run: () => fox.openFilm?.(film.key) }));
  // "30 min" asks for films (the bar itself suggests typing it), so when one fits, the films lead.
  // Otherwise they come after everything Enter could already land on, and none is ever the first choice.
  const filmsLead = timeLimit(query) !== null;
  if (filmsLead) items.push(...filmItems);
  if (query) items.push({ kind: "Go", label: query, detail: "Search or open address", run: () => fox.navigate(state.activeTabId, query) });
  if (query && state.ui?.peek !== false) {
    const address = resolveAddressInput(query);
    const direct = normalizeNavigationUrl(query);
    if (address && direct && address.href === direct.href) items.push({ kind: "Peek", label: `Peek ${query}`, detail: address.host, run: () => fox.openPeek?.(address.href) });
  }
  const commands = commandRows(query);
  // Nothing typed: the five recent commands lead, then the open tabs. Typed: the commands it names.
  const lead = query ? leadingCommandCount(commands, query) : Math.min(5, commands.length);
  items.push(...commands.slice(0, lead).map(item => ({ ...item, group: "Do" })));
  const isListedFilm = url => films.keys.size > 0 && films.keys.has(progressKey(url));
  if (!filmsLead) items.push(...filmItems);
  const addSome = (limit, list, fits, toItem) => items.push(...list.filter(fits).slice(0, query ? limit : undefined).map(toItem));
  addSome(GROUP_LIMITS.tabs, state.tabs ?? [], tab => tab.id !== state.activeTabId && matches(query, named(tab).title, named(tab).url) && !isListedFilm(tab.url),
    tab => ({ kind: "Tab", group: "Open tabs", id: tab.id, label: named(tab).title || "New tab", detail: named(tab).detail, run: () => fox.activateTab(tab.id) }));
  addSome(GROUP_LIMITS.bookmarks, state.bookmarks ?? [], bookmark => matches(query, named(bookmark).title, named(bookmark).url) && !isListedFilm(bookmark.url),
    bookmark => ({ kind: "Bookmark", group: "Bookmarks", id: bookmark.url, label: named(bookmark).title || bookmark.url, detail: named(bookmark).detail, run: () => fox.openBookmark(bookmark.url) }));
  addSome(GROUP_LIMITS.archived, state.archivedTabs ?? [], item => matches(query, named(item).title, named(item).url, item.groupName, item.workspaceId, "archived"),
    item => ({ kind: "Archived", group: "Archived tabs", id: item.id, label: named(item).title || item.url, detail: named(item).detail, run: () => window.foxArchive.restore([item.id]) }));
  items.push(...commands.slice(lead).map(item => ({ ...item, group: lead ? "More to do" : "Do" })));
  const current = state.activeWorkspace ?? "default";
  (state.workspaces ?? []).forEach((workspace, index) => {
    if (workspace.id !== current && matches(query, "workspace switch", workspace.name)) {
      items.push({ kind: "Space", group: "Workspaces", label: `Switch to ${workspace.name}`, keys: index < 9 ? `Ctrl+Alt+${index + 1}` : undefined, run: () => fox.switchWorkspace?.(workspace.id) });
    }
  });
  if (matches(query, "new workspace create space")) items.push({ kind: "Space", group: "Workspaces", label: "New workspace…", keepOpen: true, run: () => promptWorkspace("new") });
  if (matches(query, "rename workspace")) items.push({ kind: "Space", group: "Workspaces", label: "Rename this workspace…", keepOpen: true, run: () => promptWorkspace("rename") });
  if (state.split) {
    if (matches(query, "exit split view")) items.push({ kind: "Split", group: "Split view", label: "Exit split view", run: () => fox.runCommand?.("exit-split") });
  } else {
    addSome(GROUP_LIMITS.split, visibleTabs(), tab => tab.id !== state.activeTabId && matches(query, "split view", named(tab).title, named(tab).url),
      tab => ({ kind: "Split", group: "Split view", id: tab.id, label: `Split view with ${named(tab).title || "New tab"}`, detail: named(tab).detail, run: () => fox.splitWith?.(tab.id) }));
  }
  // Typed lists are held down group by group above, so no command can be cut off the end.
  return query ? items : items.slice(0, 40 + films.rows.length);
}

// What a row is, whatever its place in the list.
const itemIdentity = item => item && JSON.stringify([item.kind, item.command ?? item.id ?? item.label]);

function filmRowParts(film) {
  const cover = document.createElement("span");
  cover.className = "film-cover";
  cover.style.backgroundColor = film.cover.colours[0];
  // The episode stands beside the title: on a cover this small it could not be read.
  cover.append(drawCover(document, { ...film.cover, label: "" }, { width: 64, height: 36 }));
  const text = document.createElement("span");
  text.className = "film-text";
  const label = Object.assign(document.createElement("span"), { className: "label", dir: "auto", textContent: film.title });
  const name = document.createElement("span");
  name.className = "film-name";
  name.append(label);
  if (film.episode) name.append(" ", Object.assign(document.createElement("span"), { className: "detail", textContent: film.episode }));
  const bar = document.createElement("span");
  bar.className = "film-progress";
  const done = document.createElement("span");
  done.style.width = `${film.share * 100}%`;
  bar.setAttribute("aria-hidden", "true");
  bar.append(done);
  const held = heldPlace(document, film.share);
  if (held) bar.append(held);
  text.append(name, bar);
  const facts = document.createElement("span");
  facts.className = "film-facts";
  facts.append(Object.assign(document.createElement("span"), { className: "film-left", textContent: film.left }),
    Object.assign(document.createElement("span"), { className: "detail", textContent: film.action }));
  return [cover, text, facts];
}

// keepChoice: the list changed by itself (a tab closed, the films arrived), so the chosen row stays the
// chosen one wherever it now is. If it is gone, the choice goes back to the top, never to a neighbour.
function renderPalette({ keepChoice = false } = {}) {
  const chosen = keepChoice ? itemIdentity(paletteItems[selected]) : null;
  paletteItems = buildPaletteItems(paletteInput.value.trim());
  if (chosen) selected = Math.max(0, paletteItems.findIndex(item => itemIdentity(item) === chosen));
  selected = Math.min(selected, Math.max(0, paletteItems.length - 1));
  paletteResults.replaceChildren(...paletteItems.flatMap((item, index) => {
    const row = document.createElement("li");
    row.id = `palette-option-${index}`;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(index === selected));
    const kind = document.createElement("span");
    kind.className = "kind";
    // Actions are the bulk of the list, so they get a small glyph; the other kinds keep a short word.
    if (item.kind === "Action") {
      kind.classList.add("glyph");
      const glyph = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      glyph.setAttribute("class", "i");
      glyph.setAttribute("aria-hidden", "true");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", "#i-bolt");
      glyph.append(use);
      kind.append(glyph);
    } else kind.textContent = item.kind;
    row.addEventListener("mousemove", () => hoverItem(index));
    row.addEventListener("click", () => choose(index));
    // Said once per group. Each row still says its kind, so a screen reader needs nothing from the heading.
    const heading = item.group && item.group !== paletteItems[index - 1]?.group ? document.createElement("li") : null;
    if (heading) {
      heading.className = "group-heading";
      heading.setAttribute("role", "presentation");
      heading.setAttribute("aria-hidden", "true");
      heading.textContent = item.group;
    }
    const withHeading = heading ? [heading, row] : [row];
    if (item.film) {
      row.classList.add("film");
      row.title = item.film.original;
      row.setAttribute("aria-label", `Film: ${item.film.original}, ${item.film.left}. ${item.film.action}`);
      row.append(...filmRowParts(item.film));
      return withHeading;
    }
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = item.label;
    if (item.detail) {
      const detail = document.createElement("span");
      detail.className = "detail";
      detail.textContent = item.detail;
      label.append(detail);
    }
    row.append(kind, label);
    if (item.choices) {
      row.setAttribute("aria-label", `${item.label}, ${FOCUS_MINUTES[focusChoice]} minutes. Left and right arrows change the length.`);
      const group = document.createElement("span");
      group.className = "choices";
      group.setAttribute("aria-hidden", "true");
      item.choices.forEach((minutes, at) => {
        const choice = document.createElement("span");
        choice.className = "choice";
        choice.textContent = String(minutes);
        choice.title = `${minutes} minutes`;
        choice.dataset.selected = String(at === focusChoice);
        choice.addEventListener("click", event => { event.stopPropagation(); focusChoice = at; choose(index); });
        group.append(choice);
      });
      row.append(group);
    }
    if (item.keys) {
      const keys = document.createElement("kbd");
      keys.textContent = item.keys;
      row.append(keys);
    }
    return withHeading;
  }));
  const activeOption = paletteResults.querySelector('[aria-selected="true"]');
  if (activeOption) paletteInput.setAttribute("aria-activedescendant", activeOption.id);
  else paletteInput.removeAttribute("aria-activedescendant");
  activeOption?.scrollIntoView?.({ block: "nearest" });
  // The heading above the first row belongs to it.
  if (selected === 0) paletteResults.scrollTop = 0;
  updatePaletteHint();
}

function hoverItem(index) {
  if (selected === index) return;
  const option = at => paletteResults.querySelector(`#palette-option-${at}`);
  option(selected)?.setAttribute("aria-selected", "false");
  selected = index;
  option(index).setAttribute("aria-selected", "true");
  paletteInput.setAttribute("aria-activedescendant", option(index).id);
  updatePaletteHint();
}

function updatePaletteHint() {
  const hint = $("#palette-hint");
  const film = paletteItems[selected]?.film;
  hint.dir = film ? "auto" : "ltr";
  // A chosen film shows its page's full title here: the row may have shortened it.
  if (film) hint.textContent = film.original;
  else if (paletteItems[selected]?.choices) hint.textContent = "↑↓ to move · ←→ to pick 25, 50 or 90 minutes · Enter to start · Esc to close";
  else hint.textContent = `↑↓ to move · Enter to open · Esc to close${paletteItems.some(item => item.film) && !paletteInput.value ? " · Type “30 min” for films that fit" : ""}`;
}

function promptWorkspace(mode) {
  paletteInput.value = "";
  palettePrompt = mode === "new"
    ? { kind: "Space", action: "Create workspace", placeholder: "Name the new workspace (e.g. Work, School)", submit: name => fox.createWorkspace?.(name) }
    : { kind: "Space", action: "Rename workspace to", placeholder: "New name for this workspace", submit: name => fox.renameWorkspace?.(name) };
  openPalette({ keepPrompt: true });
}

function openPalette({ keepPrompt = false } = {}) {
  if (!keepPrompt) palettePrompt = null;
  paletteInput.placeholder = palettePrompt?.placeholder ?? "Search tabs, bookmarks, and actions — or type an address";
  if (!palette.hidden) {
    renderPalette();
    return paletteInput.focus();
  }
  hideSuggestions();
  overlay("palette", true);
  fox.dimCaption?.(true);
  palette.hidden = false;
  paletteInput.setAttribute("aria-expanded", "true");
  paletteInput.value = "";
  selected = 0;
  renderPalette();
  paletteInput.focus();
  void loadPaletteFilms();
}

function closePalette() {
  if (palette.hidden) return;
  palette.hidden = true;
  paletteInput.setAttribute("aria-expanded", "false");
  paletteInput.removeAttribute("aria-activedescendant");
  palettePrompt = null;
  paletteFilms = [];
  filmRequest++;
  overlay("palette", false);
  fox.dimCaption?.(false);
}

function choose(index) {
  const item = paletteItems[index];
  if (item?.keepOpen) {
    item.run();
    return;
  }
  closePalette();
  if (item?.kind === "Action" && item.command) {
    paletteRecents = rememberCommand(paletteRecents, item.command);
    writeStored(RECENTS_KEY, paletteRecents);
    if (item.choices) writeStored(FOCUS_LENGTH_KEY, FOCUS_MINUTES[focusChoice]);
  }
  item?.run();
}

paletteInput.addEventListener("input", () => { selected = 0; renderPalette(); });
paletteInput.addEventListener("keydown", event => {
  // These keys belong to the input method while it is composing a word.
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    selected = (selected + step + paletteItems.length) % Math.max(paletteItems.length, 1);
    renderPalette();
  } else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey
    && paletteItems[selected]?.choices && paletteInput.selectionStart === paletteInput.value.length && paletteInput.selectionEnd === paletteInput.value.length) {
    // On the Focus session row the arrows pick 25, 50 or 90. At either end (or with the cursor
    // inside the text) they go back to moving the text cursor.
    const next = stepFocusChoice(focusChoice, event.key === "ArrowLeft" ? -1 : 1);
    if (next !== null) {
      event.preventDefault();
      focusChoice = next;
      renderPalette();
    }
  } else if (event.key === "Enter") {
    event.preventDefault();
    choose(selected);
  } else if (event.key === "Escape") {
    event.preventDefault();
    closePalette();
  }
});
palette.addEventListener("mousedown", event => { if (event.target === palette) closePalette(); });

/* Address suggestions from browsing history */
let suggestions = [];
let suggestionIndex = -1;
let suggestSeq = 0;
let searchTimer = 0;
let lastInputType = "";

function hideSuggestions({ cancel = true } = {}) {
  if (cancel) {
    clearTimeout(searchTimer);
    suggestSeq++;
  }
  if (suggestionsBox.hidden) return;
  suggestionsBox.hidden = true;
  suggestions = [];
  suggestionIndex = -1;
  address.setAttribute("aria-expanded", "false");
  address.removeAttribute("aria-activedescendant");
  overlay("suggestions", false, { refocusPage: false });
}

function renderSuggestions() {
  if (!suggestions.length) return hideSuggestions({ cancel: false });
  const rect = address.getBoundingClientRect();
  suggestionsBox.style.left = `${Math.round(rect.left)}px`;
  suggestionsBox.style.top = `${Math.round(rect.bottom + 6)}px`;
  suggestionsBox.style.width = `${Math.round(rect.width)}px`;
  suggestionsBox.replaceChildren(...suggestions.map((item, index) => {
    const row = document.createElement("li");
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(index === suggestionIndex));
    row.id = `suggestion-${index}`;
    const shown = item.url.replace(/^https?:\/\/(www\.)?/u, "").replace(/\/$/u, "");
    const isSearch = item.kind === "search";
    row.setAttribute("aria-label", item.kind === "tab" ? `Switch to tab: ${item.title || shown}, ${shown}`
      : item.kind === "bookmark" ? `Bookmark: ${item.title || shown}, ${shown}`
        : isSearch ? (item.detail ? `Search for ${item.title}` : item.title)
          : `Site: ${item.title || shown}, ${shown}`);
    const icon = item.kind === "tab" ? "i-layers" : item.kind === "bookmark" ? "i-star" : item.kind === "search" ? "i-search" : "i-globe";
    row.className = item.kind === "bookmark" ? "bookmark" : item.kind === "tab" ? "open-tab" : "";
    row.innerHTML = `<svg class="i" aria-hidden="true"><use href="#${icon}"/></svg>`;
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = item.title || hostOf(item.url);
    const url = document.createElement("span");
    url.className = "url";
    url.textContent = item.detail ?? `${item.folder ? `${item.folder} · ` : ""}${shown}`;
    row.append(title, url);
    row.addEventListener("mousedown", event => event.preventDefault());
    row.addEventListener("click", () => pick(item));
    return row;
  }));
  if (suggestionsBox.hidden) {
    suggestionsBox.hidden = false;
    overlay("suggestions", true, { refocusPage: false });
  }
  address.setAttribute("aria-expanded", "true");
  if (suggestionIndex >= 0) address.setAttribute("aria-activedescendant", `suggestion-${suggestionIndex}`);
  else address.removeAttribute("aria-activedescendant");
}

async function updateSuggestions() {
  const query = address.value.trim();
  const seq = ++suggestSeq;
  clearTimeout(searchTimer);
  // An empty box shows nothing: the list appears once something is typed.
  if (!query) { suggestions = []; suggestionIndex = -1; lastInputType = ""; renderSuggestions(); return; }
  const typedInput = !/^delete/u.test(lastInputType);
  lastInputType = "";
  const history = fox.suggest ? await fox.suggest(query) : [];
  if (seq !== suggestSeq || document.activeElement !== address) return;
  const tabRows = openTabSuggestions(query);
  // An address that's already open in a tab is offered as that tab, not as a second copy.
  const openUrls = new Set(tabRows.map(item => item.url));
  const local = [...tabRows, ...history.filter(item => !openUrls.has(item.url))];
  suggestions = local;
  suggestionIndex = -1;
  renderSuggestions();
  // Chrome-style inline completion: the rest of a visited site's name, selected after the cursor.
  const typed = address.value;
  const atEnd = address.selectionStart === typed.length && address.selectionEnd === typed.length;
  const done = typedInput && query && atEnd ? inlineCompletion(typed, history) : null;
  if (done) {
    address.value = typed + done.completion;
    address.setSelectionRange(typed.length, address.value.length);
  }
  // Search phrases arrive after a short pause and never hold up the sites above.
  if (query && fox.suggestSearch) {
    searchTimer = setTimeout(async () => {
      const web = await fox.suggestSearch(query);
      if (seq !== suggestSeq || document.activeElement !== address || !web?.length) return;
      suggestions = [...local, ...web.map(item => ({ ...item, detail: "Search" }))];
      renderSuggestions();
    }, 120);
  }
}

function go(value) {
  typedAddress.delete(state.activeTabId);
  hideSuggestions();
  address.blur();
  fox.navigate(state.activeTabId, value);
}

// Open tabs in this workspace whose title or address matches what's typed, offered as "Switch to tab"
// rows above history (two at most, so the site list stays the main thing). The tab on screen is skipped.
function openTabSuggestions(query) {
  if (!query) return [];
  return visibleTabs()
    .filter(tab => tab.id !== state.activeTabId && /^https?:/u.test(tab.url ?? "") && matches(query, tab.title, tab.url))
    .slice(0, 2)
    .map(tab => ({ kind: "tab", tabId: tab.id, url: tab.url, title: tab.title, detail: `Switch to tab \u00b7 ${hostOf(tab.url)}` }));
}

// A chosen suggestion: an open tab is switched to (and the typed text dropped); anything else is opened here.
function pick(item) {
  if (item?.kind !== "tab") return go(item.url);
  typedAddress.delete(state.activeTabId);
  hideSuggestions();
  address.blur();
  void fox.activateTab(item.tabId);
}

/* Downloads */
let downloads = [];

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const power = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** power).toFixed(power ? 1 : 0)} ${units[power]}`;
}

const isDownloading = item => item.state === "downloading" || item.state === "starting";

function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return `${seconds}s left`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m left`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m left`;
}

function downloadStatus(item) {
  if (item.state === "completed") return formatBytes(item.total > 0 ? item.total : item.received);
  if (item.state === "cancelled") return "Cancelled";
  if (item.state === "failed") return item.error ? `Failed — ${item.error}` : "Failed";
  if (item.state === "queued") return item.held ? "Waiting for the queue" : "Queued";
  if (item.state === "starting") return "Connecting…";
  const size = item.total > 0 ? `${formatBytes(item.received)} of ${formatBytes(item.total)}` : formatBytes(item.received);
  if (item.state === "paused") return `Paused · ${size}`;
  return [size, item.speed ? `${formatBytes(item.speed)}/s` : "", formatEta(item.eta)].filter(Boolean).join(" · ");
}

function actionButton(label, onClick, icon) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = icon ? "icon" : "";
  if (icon) button.innerHTML = `<svg class="i" aria-hidden="true"><use href="#${icon}"/></svg>`;
  else button.textContent = label;
  setTooltip(button, label);
  button.addEventListener("click", onClick);
  return button;
}

function renderDownloads() {
  const active = downloads.filter(isDownloading);
  const total = active.reduce((sum, item) => sum + (item.total > 0 ? item.total : 0), 0);
  const received = active.reduce((sum, item) => sum + (item.received || 0), 0);
  downloadsButton.hidden = !downloads.length;
  downloadsButton.classList.toggle("active", active.length > 0);
  downloadsButton.style.setProperty("--progress", total ? String(received / total) : active.length ? "0.15" : "0");
  $("#downloads-count").textContent = active.length > 1 ? String(active.length) : "";
  setTooltip(downloadsButton, active.length ? `Downloads — ${active.length} in progress` : "Downloads", "downloads");
  if (downloadsLayer.hidden) return;
  downloadsList.replaceChildren(...(downloads.length ? downloads.map(item => {
    const row = document.createElement("li");
    const name = document.createElement("span");
    name.className = `name${item.state === "completed" ? " link" : ""}`;
    name.textContent = item.fileName;
    name.title = item.url;
    if (item.state === "completed") name.addEventListener("click", () => fox.openDownload?.(item.id));
    const status = document.createElement("span");
    status.className = `status${item.state === "failed" ? " bad" : ""}`;
    status.textContent = downloadStatus(item);
    const actions = document.createElement("span");
    actions.className = "actions";
    if (item.state === "completed") {
      actions.append(actionButton("Show in folder", () => fox.showDownload?.(item.id), "i-folder"));
    } else if (isDownloading(item) || item.state === "queued" || item.state === "paused") {
      actions.append(item.state === "paused"
        ? actionButton("Resume", () => fox.downloadAction?.(item.id, "resume"), "i-play")
        : actionButton("Pause", () => fox.downloadAction?.(item.id, "pause"), "i-pause"));
      actions.append(actionButton("Cancel", () => fox.downloadAction?.(item.id, "cancel"), "i-close"));
    } else if (item.state === "failed") {
      actions.append(actionButton("Retry", () => fox.downloadAction?.(item.id, "retry"), "i-reload"));
    }
    if (!isDownloading(item)) actions.append(actionButton("Remove from list", () => fox.downloadAction?.(item.id, "remove"), "i-close"));
    row.append(name, actions, status);
    if (isDownloading(item) || item.state === "paused") {
      const bar = document.createElement("span");
      bar.className = "bar";
      bar.style.setProperty("--progress", item.total > 0 ? String(item.received / item.total) : "0");
      bar.append(document.createElement("span"));
      row.append(bar);
    }
    return row;
  }) : [Object.assign(document.createElement("li"), { className: "empty", textContent: "No downloads yet" })]));
}

function openDownloads() {
  hideSuggestions();
  downloadsLayer.hidden = false;
  $("#downloads-panel").style.top = `${Math.round($(".toolbar").getBoundingClientRect().bottom + 4)}px`;
  overlay("downloads", true);
  renderDownloads();
}

function closeDownloads() {
  if (downloadsLayer.hidden) return;
  downloadsLayer.hidden = true;
  overlay("downloads", false);
}

downloadsButton.addEventListener("click", () => (downloadsLayer.hidden ? openDownloads() : closeDownloads()));
downloadsLayer.addEventListener("mousedown", event => { if (event.target === downloadsLayer) closeDownloads(); });
$("#downloads-clear").addEventListener("click", () => fox.clearDownloads?.());
$("#downloads-folder").addEventListener("click", () => fox.openDownloadsFolder?.());
$("#downloads-manager").addEventListener("click", () => { closeDownloads(); fox.openDownloadManager?.(); });
setTooltip($("#downloads-manager"), "Open the download manager");

/* Media grabber: videos and streams the current page played */
const mediaButton = $("#media-button");
const filmButton = $("#film-button");
const mediaLayer = $("#media-layer");
/* Download video from any site (yt-dlp): look up the page, then offer qualities. */
let videoLookup = 0;
async function findVideo(url = "") {
  const seq = ++videoLookup;
  const tabId = state.activeTabId;
  const status = $("#video-status");
  const choices = $("#video-choices");
  $("#video-found").hidden = true;
  choices.replaceChildren();
  status.textContent = "Looking for video on this page…";
  const info = await fox.inspectVideo?.(tabId, url || null);
  if (seq !== videoLookup || mediaLayer.hidden) return;
  if (!info || info.cancelled) {
    status.textContent = "";
    choices.replaceChildren(actionButton("Find video on this page", () => void findVideo(url), "i-video"));
    return;
  }
  if (info.error) {
    status.textContent = info.error;
    return;
  }
  status.textContent = info.isPlaylist ? "This is a playlist: Squelch downloads the video on this page." : "";
  $("#video-found").hidden = false;
  $("#video-thumb").src = info.thumbnail || "";
  $("#video-thumb").hidden = !info.thumbnail;
  $("#video-title").textContent = info.title;
  const minutes = info.duration ? `${Math.floor(info.duration / 60)}:${String(Math.round(info.duration % 60)).padStart(2, "0")}` : "";
  $("#video-meta").textContent = [info.site, minutes].filter(Boolean).join(" · ");
  choices.replaceChildren(...info.choices.map((choice, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = index === 0 ? "primary" : "";
    button.textContent = choice.label;
    if (choice.size) button.append(Object.assign(document.createElement("small"), { textContent: `~${formatBytes(choice.size)}` }));
    button.addEventListener("click", async () => {
      await fox.downloadVideo?.(tabId, info.url, choice.id, info.title);
      closeMedia();
    });
    return button;
  }));
}

async function openMedia(videoUrl = "", findNow = false) {
  const list = await fox.listMedia?.(state.activeTabId) ?? [];
  const active = (state.tabs ?? []).find(tab => tab.id === state.activeTabId);
  const choices = $("#video-choices");
  $("#video-finder").hidden = !active?.canDownloadVideo && !videoUrl;
  $("#video-found").hidden = true;
  $("#video-status").textContent = "";
  choices.replaceChildren(actionButton(videoUrl ? "Find video at this link" : "Find video on this page", () => void findVideo(videoUrl), "i-video"));
  $("#media-played-title").hidden = !list.length;
  hideSuggestions();
  mediaLayer.hidden = false;
  $("#media-panel").style.top = `${Math.round($(".toolbar").getBoundingClientRect().bottom + 4)}px`;
  overlay("media", true);
  $("#media-list").replaceChildren(...(list.length ? list.map(media => {
    const row = document.createElement("li");
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = media.kind === "hls" ? `${media.pageTitle || "Video stream"}` : decodeURIComponent(media.url.split("?")[0].split("/").pop() || "video");
    name.title = media.url;
    const detail = document.createElement("span");
    detail.className = "status";
    detail.textContent = media.kind === "hls" ? "Stream (HLS) · best quality" : [media.mime, media.size > 0 ? formatBytes(media.size) : ""].filter(Boolean).join(" · ");
    const actions = document.createElement("span");
    actions.className = "actions";
    actions.append(actionButton("Download", async () => {
      await fox.downloadMedia?.(state.activeTabId, media.url);
      closeMedia();
    }, "i-download"));
    row.append(name, actions, detail);
    return row;
  }) : []));
  // On video sites (or from a link) Squelch looks right away.
  if (videoUrl || findNow || (active?.videoSite && !list.length)) void findVideo(videoUrl);
}
function closeMedia() {
  if (mediaLayer.hidden) return;
  mediaLayer.hidden = true;
  overlay("media", false);
}
mediaButton.addEventListener("click", () => (mediaLayer.hidden ? void openMedia() : closeMedia()));
filmButton.addEventListener("click", () => fox.runCommand?.("film-mode"));
fox.onVideoOpen?.(url => { void openMedia(typeof url === "string" ? url : ""); });
// The button on a page's video: go straight to looking up its qualities.
fox.onVideoFind?.(() => { void openMedia("", true); });
mediaLayer.addEventListener("mousedown", event => { if (event.target === mediaLayer) closeMedia(); });

/* Clipboard catch: an offer to download a copied file link */
fox.onBookmarkSaved?.(id => showBookmarkSaved(id));
fox.onClipboardOffer?.(({ url, name }) => {
  toastBox.replaceChildren(document.createTextNode(`Download ${name}? `));
  const accept = document.createElement("button");
  accept.type = "button";
  accept.className = "toast-action";
  accept.textContent = "Download";
  accept.addEventListener("click", () => { void fox.downloadUrl?.(url); toastBox.classList.remove("show"); });
  toastBox.append(accept);
  revealToast("show", "actionable");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBox.classList.remove("show", "actionable"), 8000);
});
/* A newer release (public edition), one toast either way. "is available" (Download, Later) when
   Squelch only tells: Download opens the release page in a tab. "is ready" (Restart now, Later) when
   Squelch has already downloaded and verified it: it installs on close, or now with a restart. */
fox.onUpdateOffer?.(({ version, ready }) => {
  clearTimeout(toastTimer);
  const name = `Squelch ${String(version).slice(0, 40)}`;
  toastBox.replaceChildren(Object.assign(document.createElement("span"), { textContent: ready ? `${name} is ready. It installs when you close Squelch.` : `${name} is available` }));
  const first = ready ? ["Restart now", () => void fox.runCommand?.("restart-to-update")] : ["Download", () => void fox.openUpdateRelease?.()];
  for (const [label, run] of [first, ["Later", () => {}]]) {
    const button = Object.assign(document.createElement("button"), { type: "button", className: "toast-action", textContent: label });
    button.addEventListener("click", () => {
      run();
      toastBox.classList.remove("show", "actionable");
      toastBox.replaceChildren();
    });
    toastBox.append(button);
  }
  revealToast("show", "actionable");
  // Stays while a keyboard user is choosing, like the other action toasts.
  toastTimer = setTimeout(() => { if (!toastBox.contains(document.activeElement)) toastBox.classList.remove("show", "actionable"); }, 20000);
});
setTooltip($("#downloads-folder"), "Open Downloads folder");

/* Site permission prompts */
const permissionBar = $("#permission-bar");
let permissionQueue = [];

function joinLabels(labels) {
  return labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}` : labels[0] ?? "";
}

function renderPermission() {
  const request = permissionQueue[0];
  const wasHidden = permissionBar.hidden;
  permissionBar.hidden = !request;
  if (request) {
    const text = $("#permission-text");
    const site = document.createElement("strong");
    site.textContent = hostOf(request.origin) || request.origin;
    text.replaceChildren(site, document.createTextNode(` wants to ${joinLabels(request.labels)}${permissionQueue.length > 1 ? ` (+${permissionQueue.length - 1} more)` : ""}`));
    // Notifications are the only low-risk permission; other keys default to this visit.
    $("#permission-remember").checked = request.keys?.every(key => key === "notifications") ?? false;
  }
  if (wasHidden !== permissionBar.hidden) nextFrame(reportChrome);
}

function answerPermission(allow) {
  const request = permissionQueue[0];
  if (request) fox.answerPermission?.(request.id, allow, $("#permission-remember").checked);
}

$("#permission-allow").addEventListener("click", () => answerPermission(true));
$("#permission-block").addEventListener("click", () => answerPermission(false));
fox.onPermissions?.(list => {
  permissionQueue = Array.isArray(list) ? list : [];
  renderPermission();
});
fox.listPermissions?.().then(list => {
  permissionQueue = Array.isArray(list) ? list : [];
  renderPermission();
});

/* Find in page */
function openFind() {
  const wasHidden = findBar.hidden;
  findBar.hidden = false;
  if (wasHidden) nextFrame(reportChrome);
  findInput.focus();
  findInput.select();
  if (findInput.value) fox.find?.(findInput.value, { findNext: true });
}

function closeFind() {
  if (findBar.hidden) return;
  findBar.hidden = true;
  findCount.textContent = "";
  findInput.classList.remove("none");
  fox.stopFind?.();
  nextFrame(reportChrome);
}

function findStep(forward) {
  if (findInput.value) fox.find?.(findInput.value, { forward, findNext: false });
}

findInput.addEventListener("input", () => {
  if (findInput.value) fox.find?.(findInput.value, { findNext: true });
  else {
    fox.stopFind?.();
    findCount.textContent = "";
    findInput.classList.remove("none");
  }
});
findInput.addEventListener("keydown", event => {
  if (event.key === "Enter") {
    event.preventDefault();
    findStep(!event.shiftKey);
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeFind();
  }
});
$("#find-next").addEventListener("click", () => findStep(true));
$("#find-prev").addEventListener("click", () => findStep(false));
$("#find-close").addEventListener("click", closeFind);
setTooltip($("#find-next"), "Next match (Enter)");
setTooltip($("#find-prev"), "Previous match (Shift+Enter)");
setTooltip($("#find-close"), "Close (Esc)");
zoomBadge.addEventListener("click", () => fox.runCommand?.("zoom-reset"));

$("#reader-button").addEventListener("click", () => fox.runCommand?.("reader"));
$("#workspace-button").addEventListener("click", () => fox.workspaceMenu?.());
$("#split-button").addEventListener("click", () => fox.runCommand?.("exit-split"));

/* Toolbar wiring */
setTooltip($("#new-tab"), "New tab", "new-tab");
setTooltip($("#back"), "Back", "back");
setTooltip($("#forward"), "Forward", "forward");
setTooltip($("#reload"), "Reload", "reload");

$("#new-tab").addEventListener("click", () => fox.createTab());
$("#back").addEventListener("click", () => fox.goBack(state.activeTabId));
$("#forward").addEventListener("click", () => fox.goForward(state.activeTabId));
$("#reload").addEventListener("click", () => fox.reload(state.activeTabId));
// The fox logo is Squelch's menu (like Opera's), so the toolbar needs no ≡ button.
function openAppMenu() {
  const rect = $("#brand").getBoundingClientRect();
  void fox.appMenu?.(rect.left + 280, rect.bottom + 4);
}
$("#brand").addEventListener("click", openAppMenu);
setTooltip($("#brand"), "Squelch menu — history, downloads, bookmarks, zoom, settings", "app-menu");
$("#sidebar-collapse").addEventListener("click", () => fox.runCommand?.("toggle-sidebar"));
tabs.addEventListener("dblclick", event => { if (event.target === tabs) fox.createTab(); });
bookmarkToggle.addEventListener("click", async () => {
  const result = await fox.toggleBookmark(state.activeTabId);
  if (result?.ok && result.saved) showBookmarkSaved(result.id);
  else if (result?.ok) showToast("Bookmark removed");
  else if (result?.error) showToast(result.error);
});
address.addEventListener("focus", () => {
  editingAddress = true;
  renderAddressDisplay();
  address.select();
  // Suggestions wait until something is typed.
});
address.addEventListener("blur", () => {
  editingAddress = false;
  hideSuggestions();
  address.value = shownAddress(state.tabs?.find(tab => tab.id === state.activeTabId));
  // Setting the same text again keeps the "select all" from when the bar got the keyboard, and
  // Chromium keeps painting it (greyed) while you're on the page. Nothing stays selected.
  address.setSelectionRange(0, 0);
  renderAddressDisplay();
});
address.addEventListener("input", event => {
  lastInputType = event.inputType ?? "";
  const current = state.tabs?.find(tab => tab.id === state.activeTabId);
  if (current) {
    if (address.value && address.value !== current.url) typedAddress.set(current.id, { text: address.value, url: current.url ?? "" });
    else typedAddress.delete(current.id);
  }
  void updateSuggestions();
});
address.addEventListener("keydown", event => {
  if ((event.key === "ArrowDown" || event.key === "ArrowUp") && suggestions.length) {
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    suggestionIndex = (suggestionIndex + step + suggestions.length + 1) % (suggestions.length + 1);
    if (suggestionIndex === suggestions.length) suggestionIndex = -1;
    renderSuggestions();
  } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    // Like Chrome: Ctrl+Enter turns "example" into https://www.example.com.
    const word = address.value.trim();
    if (/^[a-z0-9-]+$/iu.test(word)) {
      event.preventDefault();
      go(`https://www.${word}.com`);
    }
  } else if (event.key === "Escape") {
    event.preventDefault();
    if (!suggestionsBox.hidden) return hideSuggestions();
    typedAddress.delete(state.activeTabId);
    address.value = state.tabs?.find(tab => tab.id === state.activeTabId)?.url ?? "";
    address.blur();
  }
});
$("#address-form").addEventListener("submit", event => {
  event.preventDefault();
  const picked = suggestions[suggestionIndex];
  if (picked) return pick(picked);
  const value = address.value.trim();
  if (value) go(value);
});

window.addEventListener("keydown", event => {
  if (event.isComposing || event.keyCode === 229) return;
  const name = [...openOverlays].reverse().find(key => focusSurfaces[key]);
  if (!name) return;
  const dismiss = { palette: closePalette, downloads: closeDownloads, media: closeMedia, sound: closeSound, panels: closePanelPicker, "page-tools": closePageTools }[name];
  if (event.key === "Escape" && !event.defaultPrevented) {
    event.preventDefault();
    dismiss();
  } else if (event.key === "Tab") {
    const controls = surfaceControls($(focusSurfaces[name]));
    const edge = event.shiftKey ? controls[0] : controls.at(-1);
    if (document.activeElement === edge || !controls.length) dismiss();
  }
});
window.addEventListener("resize", () => nextFrame(reportChrome));
// A shorter window makes the command bar's list shorter: keep the chosen row in it. The list has its new
// height only after layout, later than the frame that follows "resize".
if (window.ResizeObserver) new ResizeObserver(() => {
  if (!palette.hidden) paletteResults.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}).observe(paletteResults);

fox.onState(render);
fox.onFocusAddress(payload => {
  // Ctrl+L (and anything else that puts the cursor in the address bar) shows a hidden toolbar,
  // even when the address bar already had the cursor.
  if (autoHideActive()) setAutohideRevealed(true);
  closePalette();
  address.focus();
  // Keys typed in the instant before the address bar had the keyboard arrive here too.
  const text = typeof payload?.text === "string" ? payload.text : "";
  if (!text) return;
  // Continue what was typed (focusing selected it all); over the page's own address, replace it.
  const continuing = typedAddress.get(state.activeTabId)?.text === address.value && address.value;
  const at = continuing ? address.value.length : 0;
  address.setRangeText(text, at, continuing ? at : address.value.length, "end");
  address.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: text, bubbles: true }));
});
fox.onCommand?.(name => {
  if (name === "command-bar") openPalette();
  else if (name === "new-workspace") promptWorkspace("new");
  else if (name === "rename-workspace") promptWorkspace("rename");
  else if (name === "find") openFind();
  else if (name === "find-next" || name === "find-previous") {
    if (!findBar.hidden) findStep(name === "find-next");
  }
  else if (name === "downloads") openDownloads();
  else if (name === "login-menu") openLoginMenu();
  else if (name === "add-panel") openPanelPicker();
  else if (name === "app-menu") openAppMenu();
  else if (name === "extensions") openExtensionsMenu();
});
fox.onDownloads?.(list => {
  downloads = Array.isArray(list) ? list : [];
  renderDownloads();
});
fox.listDownloads?.().then(list => {
  downloads = Array.isArray(list) ? list : [];
  renderDownloads();
});
fox.onFindResult?.(({ active, total }) => {
  if (findBar.hidden || !findInput.value) return;
  findCount.textContent = total ? `${active} of ${total}` : "No results";
  findInput.classList.toggle("none", !total);
});
fox.onToast?.(showToast);
window.foxArchive?.onTidied(({ token, count }) => {
  clearTimeout(toastTimer);
  toastBox.replaceChildren(Object.assign(document.createElement("span"), { textContent: `Tidied ${count} ${count === 1 ? "tab" : "tabs"}` }));
  const hide = () => {
    if (toastBox.contains(document.activeElement)) return;
    toastBox.classList.remove("show", "actionable");
    toastBox.replaceChildren();
  };
  for (const [label, run] of [
    ["Undo", () => window.foxArchive.undo(token)],
    ["View", () => fox.runCommand("archived-tabs")]
  ]) {
    const button = Object.assign(document.createElement("button"), { type: "button", className: "toast-action", textContent: label });
    button.addEventListener("click", () => {
      button.disabled = true;
      void Promise.resolve(run()).then(result => {
        if (result?.ok === false) { showToast(result.error || "Couldn't restore tabs"); return; }
        toastBox.classList.remove("show", "actionable");
        toastBox.replaceChildren();
      }).catch(() => showToast("Couldn't restore tabs"));
    });
    toastBox.append(button);
  }
  revealToast("show", "actionable");
  toastBox.onfocusin = () => clearTimeout(toastTimer);
  toastBox.onfocusout = () => { toastTimer = setTimeout(hide, 12_000); };
  toastBox.onmouseenter = () => clearTimeout(toastTimer);
  toastBox.onmouseleave = () => { toastTimer = setTimeout(hide, 12_000); };
  toastTimer = setTimeout(hide, 12_000);
});
render(await fox.getState());

/* Screenshots: pick an area of the frozen page, the visible area, or the full page; then mark it up,
   copy it, or save it. */
const shot = {
  bounds: null, scale: 1, frozen: null, start: null, box: null,
  base: null, strokes: [], tool: null, drawing: null
};
const shotCanvas = $("#shot-canvas");

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The screenshot couldn't be read"));
    image.src = src;
  });
}

function closeShot() {
  $("#shot").hidden = true;
  $("#shot-edit").hidden = true;
  $("#shot-select").hidden = false;
  $("#shot-box").hidden = true;
  shot.frozen = shot.base = null;
  shot.strokes = [];
  overlay("screenshot", false);
}

fox.onScreenshot?.(async ({ image, bounds }) => {
  shot.bounds = bounds;
  shot.frozen = await loadImage(image);
  shot.scale = shot.frozen.naturalWidth / bounds.width;
  const frozen = $("#shot-frozen");
  frozen.src = image;
  Object.assign(frozen.style, { left: `${bounds.x}px`, top: `${bounds.y}px`, width: `${bounds.width}px`, height: `${bounds.height}px` });
  Object.assign($("#shot-bar").style, { top: `${bounds.y + 12}px` });
  $("#shot-select").hidden = false;
  $("#shot-select").classList.remove("selecting");
  $("#shot-edit").hidden = true;
  $("#shot-box").hidden = true;
  $("#shot").hidden = false;
  overlay("screenshot", true);
  $("#shot-select").focus?.();
});

const clampToPage = (x, y) => ({
  x: Math.min(Math.max(x, shot.bounds.x), shot.bounds.x + shot.bounds.width),
  y: Math.min(Math.max(y, shot.bounds.y), shot.bounds.y + shot.bounds.height)
});

$("#shot-select").addEventListener("pointerdown", event => {
  if (event.target.closest(".shot-bar") || event.button !== 0) return;
  shot.start = clampToPage(event.clientX, event.clientY);
  $("#shot-select").setPointerCapture(event.pointerId);
});
$("#shot-select").addEventListener("pointermove", event => {
  if (!shot.start) return;
  const end = clampToPage(event.clientX, event.clientY);
  shot.box = { x: Math.min(shot.start.x, end.x), y: Math.min(shot.start.y, end.y), width: Math.abs(end.x - shot.start.x), height: Math.abs(end.y - shot.start.y) };
  const box = $("#shot-box");
  box.hidden = false;
  $("#shot-select").classList.add("selecting");
  Object.assign(box.style, { left: `${shot.box.x}px`, top: `${shot.box.y}px`, width: `${shot.box.width}px`, height: `${shot.box.height}px` });
});
$("#shot-select").addEventListener("pointerup", () => {
  if (!shot.start) return;
  shot.start = null;
  const box = shot.box;
  shot.box = null;
  if (!box || box.width < 6 || box.height < 6) {
    $("#shot-box").hidden = true;
    $("#shot-select").classList.remove("selecting");
    return;
  }
  const { x, y, scale } = { x: (box.x - shot.bounds.x) * shot.scale, y: (box.y - shot.bounds.y) * shot.scale, scale: shot.scale };
  openShotEditor(shot.frozen, { x, y, width: box.width * scale, height: box.height * scale });
});

function openShotEditor(image, crop = { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight }) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(crop.width);
  canvas.height = Math.round(crop.height);
  canvas.getContext("2d").drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
  shot.base = canvas;
  shot.strokes = [];
  shot.tool = null;
  shotCanvas.width = canvas.width;
  shotCanvas.height = canvas.height;
  redrawShot();
  $("#shot-size").textContent = `${canvas.width} × ${canvas.height}`;
  $("#shot-select").hidden = true;
  $("#shot-edit").hidden = false;
  setShotTool(null);
}

function redrawShot() {
  const context = shotCanvas.getContext("2d");
  context.globalAlpha = 1;
  context.globalCompositeOperation = "source-over";
  context.drawImage(shot.base, 0, 0);
  for (const stroke of shot.strokes) {
    context.save();
    context.lineCap = context.lineJoin = "round";
    context.strokeStyle = stroke.color;
    context.lineWidth = stroke.width;
    context.globalAlpha = stroke.alpha;
    if (stroke.alpha < 1) context.globalCompositeOperation = "multiply";
    context.beginPath();
    stroke.points.forEach(([px, py], index) => (index ? context.lineTo(px, py) : context.moveTo(px, py)));
    context.stroke();
    context.restore();
  }
  $("#shot-undo").disabled = !shot.strokes.length;
}

function setShotTool(tool) {
  shot.tool = shot.tool === tool ? null : tool;
  $("#shot-pen").setAttribute("aria-pressed", String(shot.tool === "pen"));
  $("#shot-marker").setAttribute("aria-pressed", String(shot.tool === "marker"));
  shotCanvas.classList.toggle("drawing", Boolean(shot.tool));
}

function canvasPoint(event) {
  const rect = shotCanvas.getBoundingClientRect();
  return [(event.clientX - rect.left) * (shotCanvas.width / rect.width), (event.clientY - rect.top) * (shotCanvas.height / rect.height)];
}

shotCanvas.addEventListener("pointerdown", event => {
  if (!shot.tool || event.button !== 0) return;
  const scale = shotCanvas.width / shotCanvas.getBoundingClientRect().width;
  shot.drawing = shot.tool === "pen"
    ? { color: "#f07a2b", width: 4 * scale, alpha: 1, points: [canvasPoint(event)] }
    : { color: "#ffe14d", width: 18 * scale, alpha: 0.45, points: [canvasPoint(event)] };
  shot.strokes.push(shot.drawing);
  shotCanvas.setPointerCapture(event.pointerId);
});
shotCanvas.addEventListener("pointermove", event => {
  if (!shot.drawing) return;
  shot.drawing.points.push(canvasPoint(event));
  redrawShot();
});
shotCanvas.addEventListener("pointerup", () => { shot.drawing = null; });

$("#shot-pen").addEventListener("click", () => setShotTool("pen"));
$("#shot-marker").addEventListener("click", () => setShotTool("marker"));
$("#shot-undo").addEventListener("click", () => { shot.strokes.pop(); redrawShot(); });
$("#shot-cancel").addEventListener("click", closeShot);
$("#shot-close").addEventListener("click", closeShot);
$("#shot-visible").addEventListener("click", () => { if (shot.frozen) openShotEditor(shot.frozen); });
$("#shot-full").addEventListener("click", async () => {
  const button = $("#shot-full");
  button.disabled = true;
  button.textContent = "Capturing…";
  const result = await fox.screenshotFullPage?.();
  button.disabled = false;
  button.textContent = "Full page";
  if (!result?.ok) return showToast(result?.error ?? "The full page couldn't be captured");
  openShotEditor(await loadImage(result.image));
  if (result.cropped) showToast("The page is very long; Squelch captured the first 16,000 pixels");
});
$("#shot-copy").addEventListener("click", async () => {
  const result = await fox.screenshotCopy?.(shotCanvas.toDataURL("image/png"));
  if (result?.ok) {
    closeShot();
    showToast("Screenshot copied");
  } else showToast(result?.error ?? "Couldn't copy the screenshot");
});
for (const [id, saveAs] of [["#shot-save", false], ["#shot-save-as", true]]) {
  $(id).addEventListener("click", async () => {
    const result = await fox.screenshotSave?.(shotCanvas.toDataURL("image/png"), saveAs);
    if (result?.cancelled) return;
    if (result?.ok) {
      closeShot();
      showToast(`Saved ${result.name}`);
    } else showToast(result?.error ?? "Couldn't save the screenshot");
  });
}
document.addEventListener("keydown", event => {
  if ($("#shot").hidden) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeShot();
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c" && !$("#shot-edit").hidden) {
    event.preventDefault();
    $("#shot-copy").click();
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !$("#shot-edit").hidden) {
    event.preventDefault();
    $("#shot-undo").click();
  } else if (event.key === "Enter" && !$("#shot-edit").hidden) {
    event.preventDefault();
    $("#shot-copy").click();
  }
});

/* Double Esc to silence. The main process spots two Escapes within 400 ms (in the page or in this
   window) and asks here, because only this page knows whether the Esc belonged to something open:
   a popup, the command bar, the find bar, the address bar's suggestions. */
let lastEscapeUsed = 0;
function escapeBelongsToChrome() {
  return openOverlays.size > 0 || !palette.hidden || !findBar.hidden || !suggestionsBox.hidden || !$("#shot").hidden
    || Boolean(document.activeElement?.closest?.(INFO_BARS.join(",")));
}
// Remember an Esc that closed or cancelled something, so the quick second Esc of a pair that was
// just closing a popup does not also silence the tabs.
window.addEventListener("keydown", event => { if (event.key === "Escape" && escapeBelongsToChrome()) lastEscapeUsed = Date.now(); }, true);
window.addEventListener("keydown", event => { if (event.key === "Escape" && event.defaultPrevented) lastEscapeUsed = Date.now(); });

async function silenceTabs({ force = false } = {}) {
  if (!force && (escapeBelongsToChrome() || Date.now() - lastEscapeUsed < 500)) return;
  const result = await fox.silenceTabs?.();
  if (!result?.count) return;
  clearTimeout(toastTimer);
  const message = Object.assign(document.createElement("span"), { textContent: `Silenced ${result.count} ${result.count === 1 ? "tab" : "tabs"}` });
  const undo = Object.assign(document.createElement("button"), { type: "button", className: "toast-action", textContent: "Undo" });
  undo.addEventListener("click", async () => {
    const restored = await fox.undoSilence?.(result.token);
    toastBox.classList.remove("show", "actionable");
    showToast(restored?.ok ? "Sound restored" : "Too late to undo");
  });
  toastBox.replaceChildren(message, undo);
  revealToast("actionable", "show");
  // Undo stays available for 8 seconds, the same time the main process keeps what it needs to reverse it.
  toastTimer = setTimeout(() => toastBox.classList.remove("show", "actionable"), 8000);
}
fox.onSilenceRequest?.(() => { void silenceTabs(); });
