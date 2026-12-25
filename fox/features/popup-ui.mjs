// Pop-up and pop-under blocking, wired into Squelch: the window-open gate for every tab, the clicks the
// page tools report, the watcher that closes a pop-up that lands on an ad, and the one-per-page notice.
// The decisions themselves are pure functions in popup-blocker.mjs.
import { ipcMain } from "electron";

import { ctx } from "../app-context.mjs";
import { siteOf } from "../content-blocker.mjs";
import { cleanClickInfo, decideRedirect, decideServerRedirect, decideWindowOpen, GESTURE_MS, WATCH_MS, WATCH_NAVIGATIONS } from "../popup-blocker.mjs";
import { evaluatePopupRules } from "../popup-rules.mjs";
import { recordShieldEvent, shieldPage } from "./shield-ui.mjs";

const MAX_CLICKS = 300;
const NOTICE_MS = 20_000;
// The last real click each page (webContents id) reported.
const clicks = new Map();
// The notice shown for a tab: { site, host, url, document }. Gone when the page navigates or after a while.
const notices = new Map();
// The page load (Shield's document counter) each page last showed a notice for: one per page load.
const noticed = new Map();

const hostOf = url => { try { return new URL(url).hostname; } catch { return ""; } };
const siteOfUrl = url => siteOf(hostOf(url));

// What the toolbar shows for a tab: the current notice, if it belongs to the page that is loaded now.
export function popupNoticeFor(tabId, document) {
  const notice = notices.get(tabId);
  if (!notice || notice.document !== document) return null;
  return { site: notice.site, host: notice.host, canOpen: Boolean(notice.url) };
}

function setting() {
  const { prefs = {}, blockerAllowlist = [], popupAllowlist = [] } = ctx.popupSettings?.() ?? {};
  return { prefs, blockerAllowlist, popupAllowlist };
}

// A pop-up was stopped: count it in Shield as an ad, and tell the user once per page load.
function noteBlocked(tabId, contents, { url, openerUrl }) {
  if (contents.isDestroyed?.()) return;
  recordShieldEvent(contents.id, "ads", hostOf(url) || null, ctx.isPrivateTab?.(tabId) === true);
  const document = shieldPage(contents.id).document;
  if (noticed.get(contents.id) !== document) {
    noticed.set(contents.id, document);
    const notice = { site: siteOfUrl(openerUrl), host: hostOf(url), url: /^https?:/u.test(url) ? url : "", document };
    notices.set(tabId, notice);
    const timer = setTimeout(() => {
      if (notices.get(tabId) === notice) { notices.delete(tabId); void ctx.publishBrowserState(); }
    }, NOTICE_MS);
    timer.unref?.();
  }
  void ctx.publishBrowserState();
}

// Closes a pop-up that turned out to be an ad, and gives the page that opened it the credit.
function closePopup(win, { popupTabId, openerTabId, openerContents, openerUrl, url }) {
  const tabs = win.tabManager;
  if (tabs.getState().activeTabId === popupTabId && tabs.getState().tabs.some(tab => tab.id === openerTabId)) tabs.activateTab(openerTabId);
  tabs.closeTab(popupTabId, { remember: false });
  noteBlocked(openerTabId, openerContents, { url, openerUrl });
}

// A pop-up that opened blank, or at an address that redirects: if it lands on an ad within its first few
// navigations, it is closed and the page that opened it gets the credit.
function watchPopup(win, { popupTabId, popupContents, openerTabId, openerContents, openerUrl, click, openedAt }) {
  if (!popupContents || popupContents.isDestroyed?.()) return;
  const seen = new Set();
  let finished = false;
  const stop = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (popupContents.isDestroyed?.()) return;
    for (const [name, listener] of listeners) popupContents.removeListener?.(name, listener);
  };
  const timer = setTimeout(stop, WATCH_MS);
  timer.unref?.();
  const isAd = url => {
    const { prefs, blockerAllowlist, popupAllowlist } = setting();
    const verdict = decideWindowOpen({ openerUrl, targetUrl: url, click, now: openedAt, prefs, allowlist: popupAllowlist, blockerAllowlist, rules: ctx.popupMatchers?.() ?? [] });
    // Settings can change while this window is being watched (including Always allow).
    if (["disabled", "allowlisted"].includes(verdict.reason)) return false;
    if (prefs.contentBlocking !== false && (ctx.popupAdHost?.(url) || evaluatePopupRules(ctx.popupMatchers?.() ?? [], url, openerUrl) === "block")) return true;
    return !verdict.allow;
  };
  const visit = url => {
    if (finished || !/^https?:/u.test(String(url)) || seen.has(url)) return;
    seen.add(url);
    if (isAd(url)) {
      stop();
      closePopup(win, { popupTabId, openerTabId, openerContents, openerUrl, url });
    } else if (seen.size >= WATCH_NAVIGATIONS) stop();
  };
  const listeners = [
    ["did-start-navigation", (_event, url, _inPlace, isMainFrame) => { if (isMainFrame !== false) visit(url); }],
    ["will-redirect", (_event, url, _inPlace, isMainFrame) => { if (isMainFrame !== false) visit(url); }]
  ];
  for (const [name, listener] of listeners) popupContents.on(name, listener);
  popupContents.once?.("destroyed", () => { finished = true; clearTimeout(timer); });
}

// The last window each page was allowed to open from a click: { at, clickAt, targetSite }.
const opens = new Map();
const watchedTabs = new WeakSet();
// Page loads that began at an address on the opener's own site and may still be redirected to an ad by the
// server, by webContents id: { openerUrl, startUrl, click, at, popup? }. popup: how to close a new tab.
const loads = new Map();

// One server redirect of such a load. Cancelling it here means the ad address is never even requested.
function judgeRedirect(knownTabId, contents, event, destinationUrl) {
  const load = loads.get(contents.id);
  if (!load) return;
  const { prefs, blockerAllowlist, popupAllowlist } = setting();
  const lists = prefs.contentBlocking !== false;
  const rule = lists ? evaluatePopupRules(ctx.popupMatchers?.() ?? [], destinationUrl, load.openerUrl) : null;
  const verdict = decideServerRedirect({
    openerUrl: load.openerUrl, startUrl: load.startUrl, destinationUrl, click: load.click, now: load.at, newWindow: Boolean(load.popup),
    prefs, allowlist: popupAllowlist, blockerAllowlist,
    listed: lists && (rule === "block" || Boolean(ctx.redirectAdHost?.(destinationUrl))), listException: rule === "allow"
  });
  if (verdict.allow) return;
  loads.delete(contents.id);
  event.preventDefault?.();
  if (load.popup) return load.popup.close(destinationUrl);
  const tabId = knownTabId ?? ctx.tabIdOfContents?.(contents);
  if (tabId) noteBlocked(tabId, contents, { url: destinationUrl, openerUrl: load.openerUrl });
}

// The tab-under trick: a click opens the real content in a new window and sends this tab to an ad.
// A page that has just opened a window from a click may not send its own tab to another site from that same click.
function watchOwnTab(knownTabId, contents) {
  if (watchedTabs.has(contents) || typeof contents.on !== "function") return;
  watchedTabs.add(contents);
  contents.on("will-navigate", (event, legacyUrl, legacyInPlace, legacyMainFrame) => {
    const destinationUrl = event?.url ?? legacyUrl;
    if ((event?.isMainFrame ?? legacyMainFrame) === false || (event?.isSameDocument ?? legacyInPlace) === true) return;
    const { prefs, blockerAllowlist, popupAllowlist } = setting();
    const openerUrl = contents.getURL();
    // A listed ad host (the filter lists' frame or $popup rules) is refused even with no click behind it.
    const adDestination = prefs.contentBlocking !== false && (Boolean(ctx.popupAdHost?.(destinationUrl)) || evaluatePopupRules(ctx.popupMatchers?.() ?? [], destinationUrl, openerUrl) === "block");
    const verdict = decideRedirect({
      openerUrl, destinationUrl, opened: opens.get(contents.id) ?? null, click: clicks.get(contents.id) ?? null,
      now: Date.now(), prefs, allowlist: popupAllowlist, blockerAllowlist, adDestination
    });
    if (verdict.allow) {
      if (verdict.reason === "same-site") loads.set(contents.id, { openerUrl, startUrl: destinationUrl, click: clicks.get(contents.id) ?? null, at: Date.now() });
      return;
    }
    event.preventDefault();
    if (verdict.reason === "click-hijack") tellPage(contents);
    const tabId = knownTabId ?? ctx.tabIdOfContents?.(contents);
    if (tabId) noteBlocked(tabId, contents, { url: destinationUrl, openerUrl: contents.getURL() });
  });
  contents.on("will-redirect", (event, legacyUrl, legacyInPlace, legacyMainFrame) => {
    if ((event?.isMainFrame ?? legacyMainFrame) !== false) judgeRedirect(knownTabId, contents, event, event?.url ?? legacyUrl);
  });
  // Another load (a typed address, a bookmark) replaces the one being watched. This event comes before
  // will-navigate, and for a new tab it may come before or after the tab is handed over, hence the comparison.
  contents.on("did-start-navigation", (event, legacyUrl, legacyInPlace, legacyMainFrame) => {
    if ((event?.isMainFrame ?? legacyMainFrame) === false || (event?.isSameDocument ?? legacyInPlace) === true) return;
    if (loads.has(contents.id) && loads.get(contents.id).startUrl !== (event?.url ?? legacyUrl)) loads.delete(contents.id);
  });
  // A new page in the tab starts with no click and no window opened: neither the tab-under rule nor a
  // notification prompt may lean on a click made on the page before.
  contents.on("did-navigate", () => { opens.delete(contents.id); clicks.delete(contents.id); loads.delete(contents.id); });
  contents.once?.("destroyed", () => { opens.delete(contents.id); loads.delete(contents.id); });
}

// Every tab is watched from the start, so a page that sends itself to an ad network without a click is stopped too.
export function watchTabNavigations(contents) {
  watchOwnTab(null, contents);
}

// Was there a real click on this page a moment ago? (Notification prompts need one.)
export function hadRecentClick(contentsId, now = Date.now()) {
  const click = clicks.get(contentsId);
  return Boolean(click) && now - click.at <= GESTURE_MS && now - click.at >= -250;
}

// A pop-up a click asked for was refused: the page tools then stop a wordless layer laid over the player or
// the page (the click-catcher that was pressed) from catching clicks, so the next click reaches the player.
function tellPage(contents) {
  try { if (!contents.isDestroyed?.()) contents.send?.("fox:page-tools:popup-blocked"); } catch { /* the page went away */ }
}

// The tab manager asks this for every window.open and target=_blank. The answer is
// { action: "deny" | "open" | "blank", opened? }.
export function windowOpenGate(win) {
  return ({ tabId, contents, url, blank }) => {
    const openerUrl = contents.getURL();
    const click = clicks.get(contents.id) ?? null;
    const now = Date.now();
    const { prefs, blockerAllowlist, popupAllowlist } = setting();
    const verdict = decideWindowOpen({ openerUrl, targetUrl: url, click, now, prefs, allowlist: popupAllowlist, blockerAllowlist, rules: ctx.popupMatchers?.() ?? [] });
    if (!verdict.allow) {
      if (verdict.reason !== "not-a-web-address") noteBlocked(tabId, contents, { url, openerUrl });
      if (click && now - click.at <= GESTURE_MS) tellPage(contents);
      return { action: "deny" };
    }
    watchOwnTab(tabId, contents);
    if (click && now - click.at <= GESTURE_MS) opens.set(contents.id, { at: now, clickAt: click.at, targetSite: url ? siteOfUrl(url) : "" });
    return {
      action: blank ? "blank" : "open",
      opened: (popupTabId, popupContents) => {
        if (!verdict.watch && !verdict.watchRedirects) return;
        const contentsOfPopup = popupContents ?? win.tabManager.getTabViews().find(item => item.id === popupTabId)?.view.webContents;
        if (verdict.watchRedirects) {
          if (!contentsOfPopup || contentsOfPopup.isDestroyed?.()) return;
          watchOwnTab(popupTabId, contentsOfPopup);
          loads.set(contentsOfPopup.id, { openerUrl, startUrl: url, click, at: now, popup: {
            close: adUrl => closePopup(win, { popupTabId, openerTabId: tabId, openerContents: contents, openerUrl, url: adUrl })
          } });
          return;
        }
        watchPopup(win, { popupTabId, popupContents: contentsOfPopup, openerTabId: tabId, openerContents: contents, openerUrl, click, openedAt: now });
      }
    };
  };
}

export function registerPopupBlocker() {
  // The page tools report each real click before the page's own handlers run, so the gate above knows
  // what the user pressed. Sent async (no reply): pointerdown precedes click and IPC is ordered, so the gate still sees it first.
  ipcMain.on("fox:page-tools:click", (event, info) => {
    const click = cleanClickInfo(info, Date.now());
    if (!click || event.sender.isDestroyed()) return;
    clicks.delete(event.sender.id);
    clicks.set(event.sender.id, click);
    // From the first real click on, the page may not hijack a click to send its tab to an ad.
    watchOwnTab(null, event.sender);
    if (clicks.size > MAX_CLICKS) clicks.delete(clicks.keys().next().value);
  });
  // The notice's buttons: Allow once opens what was blocked; Always allow remembers the site.
  ipcMain.handle("fox:popup:answer", async (event, { tabId, choice } = {}) => {
    if (!ctx.fromUi?.(event) || typeof tabId !== "string" || !["once", "always", "dismiss"].includes(choice)) return { ok: false };
    const notice = notices.get(tabId);
    notices.delete(tabId);
    if (notice && choice !== "dismiss") {
      const owner = ctx.windowOfTab?.(tabId) ?? ctx.currentWindow;
      if (choice === "always") await ctx.allowPopupsOn(notice.site);
      if (notice.url) owner?.tabManager.createTab(notice.url, { openerId: tabId });
    }
    await ctx.publishBrowserState();
    return { ok: true };
  });
}
