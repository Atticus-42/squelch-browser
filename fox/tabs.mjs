import { randomUUID } from "node:crypto";
import { normalizeNavigationUrl, pageAddress, pageNavigationAllowed } from "./url-policy.mjs";

const MAX_CLOSED = 25;
// Chrome's zoom steps.
export const ZOOM_LEVELS = Object.freeze([0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5]);

function safeFavicon(candidates) {
  for (const value of candidates ?? []) {
    if (typeof value !== "string" || value.length > 4096) continue;
    if (/^https?:\/\//iu.test(value) || /^data:image\//iu.test(value)) return value;
  }
  return "";
}

// The step closest to a zoom factor (for values that aren't one of Chrome's steps).
export function nearestZoom(factor) {
  const value = Number(factor);
  if (!Number.isFinite(value) || value <= 0) return 1;
  return ZOOM_LEVELS.reduce((best, level) => (Math.abs(Math.log(level / value)) < Math.abs(Math.log(best / value)) ? level : best));
}

// `reset` is the default zoom that direction 0 (Ctrl+0) returns to.
export function nextZoom(current, direction, reset = 1) {
  if (direction === 0) return reset;
  const index = ZOOM_LEVELS.findIndex(level => level >= current - 0.001);
  const at = index < 0 ? ZOOM_LEVELS.length - 1 : index;
  const exact = Math.abs(ZOOM_LEVELS[at] - current) < 0.001;
  const next = direction > 0 ? (exact ? at + 1 : at) : at - 1;
  return ZOOM_LEVELS[Math.min(Math.max(next, 0), ZOOM_LEVELS.length - 1)];
}

export const DEFAULT_WORKSPACE = "default";
// Private browsing: its tabs use an in-memory session, and closing them leaves nothing behind.
export const PRIVATE_WORKSPACE = "private";

// Tabs belong to workspaces; only the current workspace's tabs are shown, cycled, and closed
// into. `partitionFor(workspaceId)` picks each workspace's browsing session (separate logins).
// Chrome's tab group colors, so groups look familiar.
export const GROUP_COLORS = Object.freeze(["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"]);

export function createTabManager({ createWebContentsView, attachPageView, onState = () => {}, onNavigating = () => {}, onViewCreated = () => {}, preloadPath, newTabPage = () => null, ownPage = () => false, partitionFor = () => undefined, now = Date.now, restoreSnapshot = () => {}, defaultZoom = () => 1, workspace: startWorkspace = DEFAULT_WORKSPACE, onWindowOpen = null, localAddress = () => null }) {
  const tabs = new Map();
  const groups = new Map();
  const order = [];
  const closed = [];
  const lastActive = new Map();
  let activeTabId = null;
  let workspace = startWorkspace;

  const visible = () => order.filter(id => tabs.get(id).workspaceId === workspace);
  // A tab's page can be gone (closed elsewhere, or its process lost) while the tab stays listed.
  const liveContents = tab => {
    const contents = tab?.view?.webContents;
    return contents && !contents.isDestroyed?.() ? contents : null;
  };
  const historyFlag = (tab, method) => {
    const contents = liveContents(tab);
    if (!contents) return false;
    return contents.navigationHistory?.[method]?.() ?? contents[method]?.() ?? false;
  };

  // Whether the tab shows the new tab page, or nothing at all yet. A file on this computer or a blank
  // pop-up has no web address either, and must not be replaced.
  function onNewTabPage(tab) {
    const contents = liveContents(tab);
    if (!contents || tab.url || tab.localUrl) return false;
    const shown = contents.getURL?.() ?? "";
    return !shown || pageAddress(shown) === pageAddress(newTabPage(tab.workspaceId) ?? "");
  }

  // A new tab's page is a file of ours. Should it fail to load, the tab would stay blank with nothing to
  // press, so it is tried once more, unless the person has gone somewhere in the meantime.
  function openNewTabPage(tab, again = true) {
    const page = newTabPage(tab.workspaceId);
    const contents = liveContents(tab);
    if (!page || !contents) return false;
    void Promise.resolve(contents.loadURL?.(page)).catch(() => {
      if (again) setTimeout(() => { if (tabs.get(tab.id) === tab && liveContents(tab) === contents && onNewTabPage(tab) && !contents.isLoading?.()) openNewTabPage(tab, false); }, 300);
    });
    return true;
  }

  function state() {
    return {
      activeTabId,
      activeWorkspace: workspace,
      tabs: order.map(id => tabs.get(id)).map(tab => ({
        id: tab.id, url: tab.url, localUrl: tab.localUrl ?? "", title: tab.title, favicon: tab.favicon, loading: tab.loading, zoom: tab.zoom, pinned: tab.pinned,
        workspaceId: tab.workspaceId, sleeping: Boolean(tab.sleeping), pending: Boolean(tab.pending), lastUsedAt: tab.lastUsedAt, hiddenAt: tab.hiddenAt, groupId: tab.groupId ?? null,
        audible: Boolean(tab.audible), muted: Boolean(tab.muted), autoRefresh: tab.autoRefresh ?? 0,
        canGoBack: historyFlag(tab, "canGoBack"),
        canGoForward: historyFlag(tab, "canGoForward")
      })),
      groups: [...groups.values()].map(group => ({ ...group }))
    };
  }

  function publish() { onState(state()); }

  const pinnedCount = () => order.filter(id => tabs.get(id).pinned).length;

  function activateTab(id) {
    const tab = tabs.get(id);
    if (!tab) return false;
    if (activeTabId && activeTabId !== id && tabs.has(activeTabId)) { const left = tabs.get(activeTabId); left.hiddenAt = now(); left.lastUsedAt = now(); }
    activeTabId = id;
    tab.lastUsedAt = now();
    // Switching into a collapsed group (Ctrl+Tab, closing tabs) opens it up again.
    if (tab.groupId && groups.get(tab.groupId)?.collapsed) groups.get(tab.groupId).collapsed = false;
    workspace = tab.workspaceId;
    lastActive.set(workspace, id);
    prepareView(tab);
    attachPageView(tab.view);
    tab.view.webContents.focus?.();
    resumeTab(tab);
    publish();
    return true;
  }

  // Restored (lazy) and sleeping tabs have no view at all, so they cost no memory until shown.
  // A tab whose page is gone (lost process) also gets a fresh view here and loads its address again.
  function prepareView(tab) {
    if (liveContents(tab)) return;
    buildView(tab, { quietAutoplay: Boolean(tab.sleeping) });
    if (tab.url && !tab.sleeping) tab.pending = true;
  }

  // Starts what a freshly built view is for: load the address, or bring back the slept history.
  function resumeTab(tab) {
    if (tab.pending) {
      // A restored tab loads the first time it is shown.
      tab.pending = false;
      navigate(tab.id, tab.url);
    } else if (tab.sleeping) {
      // Wake a sleeping tab: its history, scroll position, and form contents come back.
      const { entries, index, snapshot } = tab.sleeping;
      const contents = tab.view.webContents;
      tab.sleeping = null;
      void Promise.resolve(contents.navigationHistory?.restore?.({ entries, index }))
        .then(() => { if (snapshot) restoreSnapshot(contents, snapshot); })
        .catch(() => {});
    }
  }

  // Gives a view-less tab a live page without showing it (split view needs both sides alive).
  function wakeTab(id) {
    const tab = tabs.get(id);
    if (!tab) return false;
    if (liveContents(tab)) return true;
    prepareView(tab);
    resumeTab(tab);
    publish();
    return true;
  }

  // For callers that load something themselves: make sure there is a page, and drop the restore state.
  function ensureLive(tab) {
    if (!liveContents(tab)) buildView(tab);
    tab.pending = false;
    tab.sleeping = null;
    return tab.view.webContents;
  }

  function cycleTab(direction) {
    const ids = visible();
    if (ids.length < 2) return false;
    const currentIndex = ids.indexOf(activeTabId);
    const step = direction < 0 ? -1 : 1;
    return activateTab(ids[(currentIndex + step + ids.length) % ids.length]);
  }

  function activateIndex(index) {
    const ids = visible();
    if (!ids.length) return false;
    return activateTab(index < 0 ? ids[ids.length - 1] : ids[index]);
  }

  // Shows another workspace: its last active tab, or a new tab when it has none.
  function switchWorkspace(id) {
    if (typeof id !== "string" || !id) return false;
    workspace = id;
    const remembered = lastActive.get(id);
    const target = remembered && tabs.get(remembered)?.workspaceId === id ? remembered : visible()[0];
    if (target) return activateTab(target);
    createTab();
    return true;
  }

  // Squelch's own pages that stand for a web address (the PDF editor) show that address.
  function showUrl(id, input) {
    const tab = tabs.get(id);
    const url = normalizeNavigationUrl(input);
    if (!tab || !url || tab.url === url.href) return false;
    tab.url = url.href;
    publish();
    return true;
  }

  function navigate(id, input) {
    const tab = tabs.get(id);
    const url = normalizeNavigationUrl(input);
    if (!tab || !url) return false;
    tab.url = url.href;
    try {
      void Promise.resolve(ensureLive(tab).loadURL(url.href)).catch(() => {});
    } catch {
      return false;
    }
    publish();
    return true;
  }

  function zoomTab(id, direction) {
    const tab = tabs.get(id);
    if (!tab) return null;
    tab.zoom = nextZoom(tab.zoom, direction, defaultZoom());
    liveContents(tab)?.setZoomFactor?.(tab.zoom);
    publish();
    return tab.zoom;
  }

  // What the address bar shows once the tab's page has moved to `destination`. The old address never
  // stays behind: a page that leaves the web (about:blank, data:, blob:) shows no address, so a page
  // that opened this window can't fill it while another site's address and padlock stay up.
  function settleAddress(tab, destination) {
    const safe = normalizeNavigationUrl(destination);
    if (safe) {
      tab.url = safe.href;
      tab.localUrl = "";
      return;
    }
    // A file on this computer (not one of Squelch's own pages) has no web address to show, so the
    // address bar shows the file instead; it is never saved as the tab's address or in history.
    const local = localAddress(destination);
    tab.localUrl = local ?? "";
    if (local) tab.url = "";
    else if (tab.viewSourceOf && destination === `view-source:${tab.viewSourceOf}`) tab.url = tab.viewSourceOf;
    else if (pageAddress(destination) === pageAddress(newTabPage(tab.workspaceId) ?? "") && newTabPage(tab.workspaceId)) tab.url = "";
    // Squelch's own pages that stand for the tab's address (the error page, reader view, the PDF
    // editor on a web PDF) keep it; only Squelch loads those (pages can't navigate to files).
    else if (!ownPage(destination)) tab.url = "";
  }

  function viewOptions(tab, { quietAutoplay = false } = {}) {
    const partition = partitionFor(tab.workspaceId);
    return {
      webPreferences: {
        preload: preloadPath,
        nodeIntegration: false,
        // Squelch's page scripts also load in embedded frames (a film site's player usually lives in
        // one), where they run only the video tools: speed keys, the Download button and the stream finder.
        nodeIntegrationInSubFrames: true,
        contextIsolation: true,
        sandbox: true,
        ...(partition ? { partition } : {}),
        ...(quietAutoplay ? { autoplayPolicy: "document-user-activation-required" } : {})
      }
    };
  }

  // Creates a tab's page view and wires its events. Woken tabs don't autoplay media.
  function buildView(tab, { quietAutoplay = false, existingView = null } = {}) {
    const { id } = tab;
    const view = existingView ?? createWebContentsView(viewOptions(tab, { quietAutoplay }));
    tab.view = view;
    onViewCreated(id, view);
    const contents = view.webContents;
    // Pages cannot open windows; allowed web links open as Squelch tabs instead. `onWindowOpen` (the pop-up
    // blocker) can refuse a request, or ask for a blank window so a script that opens one and then sends it
    // to an ad can be seen doing so. It answers { action: "deny" | "open" | "blank", ...extra }.
    contents.setWindowOpenHandler?.(details => {
      const target = normalizeNavigationUrl(details?.url);
      const blank = !target && (!details?.url || /^about:blank/iu.test(String(details.url)));
      if (!target && !blank) return { action: "deny" };
      const verdict = onWindowOpen ? onWindowOpen({ tabId: id, contents, url: target?.href ?? "", blank, details }) : { action: "open" };
      if (verdict?.action === "open" && target) {
        const tabId = createTab(target.href, { background: details.disposition === "background-tab", openerId: id });
        verdict.opened?.(tabId);
      } else if (verdict?.action === "blank") {
        return {
          action: "allow",
          // The window's page already exists (it keeps its link to the opener); the view must wrap it.
          createWindow: options => {
            const popup = createWebContentsView({ ...viewOptions(tab), ...(options?.webContents ? { webContents: options.webContents } : {}) });
            const tabId = createTab("", { existingView: popup, openerId: id, workspaceId: tab.workspaceId, background: details.disposition === "background-tab" });
            verdict.opened?.(tabId, popup.webContents);
            return popup.webContents;
          }
        };
      }
      return { action: "deny" };
    });
    // The tab's address before the redirects of the current load.
    let beforeRedirects = null;
    contents.on?.("did-start-navigation", (event, _destination, isInPlace, isMainFrame) => {
      if (isMainFrame !== false) onNavigating(id);
      if (isMainFrame !== false && !isInPlace) beforeRedirects = null;
    });
    // A page (or the page that opened this window) may not send the tab to data:, another site's blob:,
    // browser pages or files. Squelch's own loads don't pass through here.
    contents.on?.("will-navigate", (event, legacyUrl, _inPlace, legacyMainFrame) => {
      if ((event?.isMainFrame ?? legacyMainFrame) === false) return;
      const to = event?.url ?? legacyUrl;
      let initiatorOrigin = "";
      try { initiatorOrigin = event?.initiator?.origin ?? ""; } catch { /* the frame is gone */ }
      if (!pageNavigationAllowed({ from: contents.getURL?.() ?? "", to, initiatorOrigin })) event.preventDefault?.();
    });
    contents.on?.("will-redirect", (event, destination) => {
      if (!normalizeNavigationUrl(destination)) event.preventDefault();
      else {
        beforeRedirects ??= tab.url;
        tab.url = destination;
        // The pop-up blocker, listening after this, may cancel the redirect: the tab stays on its own page then.
        queueMicrotask(() => {
          if (!event?.defaultPrevented || tab.url !== destination || beforeRedirects === null) return;
          tab.url = beforeRedirects;
          publish();
        });
      }
    });
    contents.on?.("did-navigate", (_event, destination) => {
      settleAddress(tab, destination);
      contents.setZoomFactor?.(tab.zoom);
      publish();
    });
    contents.on?.("did-navigate-in-page", (_event, destination, isMainFrame) => {
      if (isMainFrame === false) return;
      settleAddress(tab, destination);
      publish();
    });
    contents.on?.("zoom-changed", (_event, direction) => zoomTab(id, direction === "in" ? 1 : -1));
    // Sound: the tab strip shows a speaker on tabs that are playing, and muting survives sleeping.
    if (tab.muted) contents.setAudioMuted?.(true);
    contents.on?.("audio-state-changed", event => {
      const audible = Boolean(event?.audible ?? contents.isCurrentlyAudible?.());
      if (audible === Boolean(tab.audible)) return;
      tab.audible = audible;
      publish();
    });
    contents.on?.("page-favicon-updated", (_event, favicons) => {
      tab.favicon = safeFavicon(favicons);
      publish();
    });
    contents.on?.("did-start-loading", () => { tab.loading = true; publish(); });
    contents.on?.("did-stop-loading", () => { tab.loading = false; publish(); });
    contents.on?.("page-title-updated", (_event, title) => {
      tab.title = String(title).slice(0, 160) || "New tab";
      publish();
    });
    return view;
  }

  // Frees a background tab's memory: its page is closed and the tab keeps no view, only the saved
  // navigation history (with scroll position and form contents), which comes back on return.
  function sleepTab(id, { snapshot = null } = {}) {
    const tab = tabs.get(id);
    if (!tab || id === activeTabId || tab.sleeping || tab.pending || !tab.url || !liveContents(tab)) return false;
    const contents = liveContents(tab);
    const history = contents.navigationHistory;
    const entries = history?.getAllEntries?.() ?? [];
    if (!entries.length) return false;
    const index = history.getActiveIndex?.() ?? entries.length - 1;
    tab.view = null;
    contents.close?.();
    tab.sleeping = { entries, index, snapshot };
    tab.loading = false;
    tab.audible = false;
    publish();
    return true;
  }

  // Opens a tab at the end, or right after `openerId` for links opened from a page.
  // `lazy` background tabs (session restore) keep their URL but load when first activated.
  // `history` ({ entries, index }) recreates a tab's back/forward list, e.g. when it moves between windows.
  function createTab(url, { background = false, openerId, lazy = false, title = "", zoom, pinned = false, workspaceId = workspace, history = null, lastUsedAt = now(), favicon = "", existingView = null, viewSourceOf = null } = {}) {
    const id = randomUUID();
    const tab = {
      id, view: null, url: "", title: "New tab", favicon: safeFavicon([favicon]), loading: false, zoom: ZOOM_LEVELS.includes(zoom) ? zoom : defaultZoom(),
      pinned: Boolean(pinned), workspaceId, hiddenAt: now(), lastUsedAt: Number.isFinite(lastUsedAt) && lastUsedAt >= 0 ? lastUsedAt : now()
    };
    const openerIndex = openerId ? order.indexOf(openerId) : -1;
    const pinnedSlots = pinnedCount();
    tabs.set(id, tab);
    if (tab.pinned) order.splice(pinnedSlots, 0, id);
    else if (openerIndex < 0) order.push(id);
    else {
      // Keep consecutive links from one page in the order they were opened; never among pinned tabs.
      let insertAt = Math.max(openerIndex + 1, pinnedSlots);
      while (insertAt < order.length && tabs.get(order[insertAt]).openerId === openerId) insertAt++;
      order.splice(insertAt, 0, id);
      tab.openerId = openerId;
      // Links opened from a grouped tab stay in its group, like Chrome.
      const openerGroup = tabs.get(openerId)?.groupId;
      if (openerGroup && groups.has(openerGroup) && !tab.pinned) tab.groupId = openerGroup;
    }
    if (existingView) {
      const contents = buildView(tab, { existingView }).webContents;
      tab.url = normalizeNavigationUrl(contents.getURL?.() || url)?.href ?? "";
      tab.title = String(contents.getTitle?.() || title || tab.url).slice(0, 160);
      if (!background || !activeTabId) activateTab(id);
      else publish();
      return id;
    }
    const entries = Array.isArray(history?.entries) ? history.entries.filter(entry => normalizeNavigationUrl(entry?.url)) : [];
    if (entries.length) {
      const index = Math.min(Math.max(Number(history.index) || 0, 0), entries.length - 1);
      tab.url = normalizeNavigationUrl(entries[index].url).href;
      tab.title = String(title || entries[index].title || tab.url).slice(0, 160);
      // No view yet: it is built when the tab is first shown.
      tab.sleeping = { entries, index, snapshot: null };
      if (!background || (!lazy && !activeTabId)) activateTab(id);
      else publish();
      return id;
    }
    const lazyUrl = lazy && background ? normalizeNavigationUrl(url) : null;
    if (lazyUrl) {
      tab.url = lazyUrl.href;
      tab.title = String(title || lazyUrl.hostname).slice(0, 160);
      tab.pending = true;
      publish();
      return id;
    }
    if (!background || !activeTabId) activateTab(id);
    else {
      buildView(tab);
      publish();
    }
    const contents = tab.view.webContents;
    if (viewSourceOf) {
      tab.url = viewSourceOf;
      tab.viewSourceOf = viewSourceOf;
      void Promise.resolve(contents.loadURL?.(`view-source:${viewSourceOf}`)).catch(() => {});
    } else if (url) navigate(id, url);
    else openNewTabPage(tab);
    return id;
  }

  // `remember: false` leaves no "reopen closed tab" entry (used when a tab moves to another window).
  function closeTab(id, { remember = true } = {}) {
    const tab = tabs.get(id);
    if (!tab) return false;
    const siblings = order.filter(other => tabs.get(other).workspaceId === tab.workspaceId);
    const index = siblings.indexOf(id);
    order.splice(order.indexOf(id), 1);
    siblings.splice(index, 1);
    tabs.delete(id);
    for (const other of tabs.values()) if (other.openerId === id) delete other.openerId;
    dropEmptyGroups();
    if (remember && tab.url && tab.workspaceId !== PRIVATE_WORKSPACE) {
      closed.push({ url: tab.url, title: tab.title ?? "", closedAt: now() });
      if (closed.length > MAX_CLOSED) closed.shift();
    }
    tab.view?.webContents?.close?.();
    if (activeTabId === id) {
      // Like Chrome: go to the tab on the right, or the left one when closing the last tab.
      const next = siblings[Math.min(index, siblings.length - 1)] ?? null;
      if (next) activateTab(next);
      else if (tab.workspaceId === PRIVATE_WORKSPACE && tabs.size) {
        // Closing the last private tab ends private browsing and returns to your normal tabs.
        activeTabId = null;
        switchWorkspace(DEFAULT_WORKSPACE);
      } else if (tabs.size) {
        // The workspace's last tab closed while other workspaces still have tabs: keep it usable.
        activeTabId = null;
        createTab(undefined, { workspaceId: tab.workspaceId });
      } else {
        activeTabId = null;
        attachPageView(null);
      }
    }
    publish();
    return true;
  }

  // Moves a tab to a position in its workspace's tab strip: pinned tabs stay first.
  function moveTab(id, toIndex) {
    const tab = tabs.get(id);
    if (!tab || !Number.isInteger(toIndex)) return false;
    order.splice(order.indexOf(id), 1);
    const strip = order.filter(other => tabs.get(other).workspaceId === tab.workspaceId);
    const pins = strip.filter(other => tabs.get(other).pinned).length;
    const [low, high] = tab.pinned ? [0, pins] : [pins, strip.length];
    const slot = Math.min(Math.max(toIndex, low), high);
    const insertAt = slot < strip.length ? order.indexOf(strip[slot]) : (strip.length ? order.indexOf(strip.at(-1)) + 1 : order.length);
    order.splice(insertAt, 0, id);
    delete tab.openerId;
    if (!tab.pinned) settleGroupAfterMove(id);
    publish();
    return true;
  }

  /* Tab groups: a group's tabs always sit next to each other in the strip. */
  function dropEmptyGroups() {
    for (const groupId of groups.keys()) {
      if (![...tabs.values()].some(tab => tab.groupId === groupId)) groups.delete(groupId);
    }
  }

  function groupMembers(groupId) {
    return order.filter(other => tabs.get(other).groupId === groupId);
  }

  // A tab dropped between two tabs of a group joins it; dropped away from its own group, it leaves.
  function settleGroupAfterMove(id) {
    const tab = tabs.get(id);
    const strip = order.filter(other => tabs.get(other).workspaceId === tab.workspaceId);
    const at = strip.indexOf(id);
    const left = tabs.get(strip[at - 1])?.groupId ?? null;
    const right = tabs.get(strip[at + 1])?.groupId ?? null;
    if (left && left === right) tab.groupId = left;
    else if (tab.groupId && left !== tab.groupId && right !== tab.groupId) delete tab.groupId;
    dropEmptyGroups();
  }

  // Puts the tabs into a group (a new one unless groupId is given), gathered after the group's first tab.
  function groupTabs(ids, { groupId = null, name = "", color = null } = {}) {
    const members = ids.filter(other => tabs.has(other) && !tabs.get(other).pinned);
    if (!members.length) return null;
    const workspaceId = tabs.get(members[0]).workspaceId;
    let group = groupId ? groups.get(groupId) : null;
    if (groupId && !group) return null;
    if (!group) {
      const used = new Set([...groups.values()].map(item => item.color));
      group = {
        id: randomUUID(), name: String(name ?? "").trim().slice(0, 40),
        color: GROUP_COLORS.includes(color) ? color : GROUP_COLORS.find(item => !used.has(item)) ?? GROUP_COLORS[groups.size % GROUP_COLORS.length],
        collapsed: false, workspaceId
      };
      groups.set(group.id, group);
    }
    const moving = members.filter(other => tabs.get(other).workspaceId === group.workspaceId);
    for (const other of moving) tabs.get(other).groupId = group.id;
    // Gather: keep everyone in the group together, anchored where its first member is.
    const all = order.filter(other => tabs.get(other).groupId === group.id);
    const anchor = order.indexOf(all[0]);
    const rest = order.filter(other => !all.includes(other));
    const insertAt = rest.indexOf(order.slice(anchor).find(other => !all.includes(other)));
    rest.splice(insertAt < 0 ? rest.length : insertAt, 0, ...all);
    order.splice(0, order.length, ...rest);
    dropEmptyGroups();
    publish();
    return group.id;
  }

  function ungroupTabs(ids) {
    let changed = false;
    for (const id of ids) {
      const tab = tabs.get(id);
      if (!tab?.groupId) continue;
      // Leaving tabs step out to the right of what remains of the group.
      const members = groupMembers(tab.groupId).filter(other => !ids.includes(other));
      delete tab.groupId;
      if (members.length) {
        order.splice(order.indexOf(id), 1);
        order.splice(order.indexOf(members.at(-1)) + 1, 0, id);
      }
      changed = true;
    }
    dropEmptyGroups();
    if (changed) publish();
    return changed;
  }

  function updateGroup(groupId, { name, color, collapsed } = {}) {
    const group = groups.get(groupId);
    if (!group) return false;
    if (typeof name === "string") group.name = name.trim().slice(0, 40);
    if (GROUP_COLORS.includes(color)) group.color = color;
    if (typeof collapsed === "boolean") {
      if (collapsed && tabs.get(activeTabId)?.groupId === groupId) {
        // Like Chrome, collapsing the group you're in moves you to the nearest tab outside it.
        const strip = visible().filter(other => tabs.get(other).groupId !== groupId && !groups.get(tabs.get(other).groupId)?.collapsed);
        if (!strip.length) return false;
        const members = groupMembers(groupId);
        const after = strip.find(other => order.indexOf(other) > order.indexOf(members.at(-1)));
        activateTab(after ?? strip.at(-1));
      }
      group.collapsed = collapsed;
    }
    publish();
    return true;
  }

  // Moves a whole group so it starts at position `toIndex` of the unpinned strip.
  function moveGroup(groupId, toIndex) {
    const group = groups.get(groupId);
    if (!group || !Number.isInteger(toIndex)) return false;
    const members = groupMembers(groupId);
    const rest = order.filter(other => !members.includes(other));
    const strip = rest.filter(other => tabs.get(other).workspaceId === group.workspaceId && !tabs.get(other).pinned);
    // Never land inside another group.
    let slot = Math.min(Math.max(toIndex, 0), strip.length);
    while (slot > 0 && slot < strip.length && tabs.get(strip[slot]).groupId && tabs.get(strip[slot]).groupId === tabs.get(strip[slot - 1]).groupId) slot--;
    const insertAt = slot < strip.length ? rest.indexOf(strip[slot]) : (strip.length ? rest.indexOf(strip.at(-1)) + 1 : rest.length);
    rest.splice(insertAt, 0, ...members);
    order.splice(0, order.length, ...rest);
    publish();
    return true;
  }

  function closeGroup(groupId) {
    const members = groupMembers(groupId);
    for (const id of members) closeTab(id);
    return members.length;
  }

  function muteTab(id, muted) {
    const tab = tabs.get(id);
    if (!tab) return false;
    tab.muted = Boolean(muted);
    liveContents(tab)?.setAudioMuted?.(tab.muted);
    publish();
    return true;
  }

  // Seconds between automatic reloads (0 = off). The timer itself lives in auto-refresh.mjs.
  function setAutoRefresh(id, seconds) {
    const tab = tabs.get(id);
    if (!tab) return false;
    tab.autoRefresh = Number(seconds) > 0 ? Number(seconds) : 0;
    publish();
    return true;
  }

  function pinTab(id, pinned) {
    const tab = tabs.get(id);
    if (!tab || tab.pinned === Boolean(pinned)) return false;
    order.splice(order.indexOf(id), 1);
    const pins = pinnedCount();
    tab.pinned = Boolean(pinned);
    if (tab.pinned) delete tab.groupId;
    dropEmptyGroups();
    order.splice(pins, 0, id);
    delete tab.openerId;
    publish();
    return true;
  }

  function invoke(id, method) {
    const tab = tabs.get(id);
    const contents = liveContents(tab);
    if (!contents) return false;
    const navigationHistory = contents.navigationHistory;
    const target = (method === "goBack" || method === "goForward") &&
      typeof navigationHistory?.[method] === "function" ? navigationHistory : contents;
    const action = target[method];
    if (typeof action !== "function") return false;
    action.call(target);
    return true;
  }

  return {
    createTab,
    activateTab,
    activateIndex,
    cycleTab,
    reopenClosedTab: () => (closed.length ? createTab(closed.pop().url) : null),
    groupTabs,
    ungroupTabs,
    muteTab,
    updateGroup,
    moveGroup,
    closeGroup,
    getGroup: groupId => (groups.has(groupId) ? { ...groups.get(groupId) } : null),
    // Recently closed tabs, newest first, for the history page.
    listClosedTabs: () => closed.slice().reverse().map(({ url, title, closedAt }, index) => ({ index, url, title, closedAt })),
    // Clearing history also forgets the closed tabs `match` ({ url, title, closedAt }) picks.
    forgetClosedTabs(match) {
      const kept = closed.filter(entry => !match({ ...entry }));
      closed.splice(0, closed.length, ...kept);
    },
    reopenClosedAt(index) {
      const at = closed.length - 1 - index;
      if (!Number.isInteger(index) || at < 0 || at >= closed.length) return null;
      const [entry] = closed.splice(at, 1);
      return createTab(entry.url);
    },
    switchWorkspace,
    showUrl,
    getActiveWorkspace: () => workspace,
    navigate,
    closeTab,
    zoomTab,
    sleepTab,
    wakeTab,
    moveTab,
    pinTab,
    setAutoRefresh,
    goBack: id => invoke(id, "goBack"),
    goForward: id => invoke(id, "goForward"),
    reload: id => invoke(id, "reload"),
    hardReload: id => invoke(id, "reloadIgnoringCache"),
    stop: id => invoke(id, "stop"),
    // Opens the page in a new tab as its source; the only place a view-source: address is allowed.
    viewSource(id) {
      const target = normalizeNavigationUrl(tabs.get(id)?.url);
      if (!target) return null;
      return createTab(undefined, { openerId: id, viewSourceOf: target.href });
    },
    // Loads the new-tab page (Squelch's home) into the tab.
    goHome(id) {
      const tab = tabs.get(id);
      const page = tab ? newTabPage(tab.workspaceId) : null;
      if (!tab || !page) return false;
      void Promise.resolve(ensureLive(tab).loadURL?.(page)).catch(() => {});
      return true;
    },
    getState: state,
    // Loads the new tab page again in a tab that shows it (its process was lost).
    reopenNewTab(id) {
      const tab = tabs.get(id);
      return Boolean(tab && onNewTabPage(tab) && openNewTabPage(tab, false));
    },
    // Takes pages out of every tab's Back and Forward, also in sleeping tabs; the page on show stays.
    forgetHistory(matches) {
      for (const tab of tabs.values()) {
        if (tab.sleeping) {
          const { entries, index } = tab.sleeping;
          const kept = entries.filter((entry, at) => at === index || !matches(entry.url));
          tab.sleeping.index = kept.indexOf(entries[index]);
          tab.sleeping.entries = kept;
          continue;
        }
        const history = liveContents(tab)?.navigationHistory;
        if (!history?.removeEntryAtIndex) continue;
        const entries = history.getAllEntries();
        const shown = history.getActiveIndex();
        for (let at = entries.length - 1; at >= 0; at--) if (at !== shown && matches(entries[at].url)) history.removeEntryAtIndex(at);
      }
    },
    // Session callers sanitize this to URL/title only; sleeping entries can contain page state.
    getSessionHistory(id) {
      const tab = tabs.get(id);
      if (!tab || tab.workspaceId === PRIVATE_WORKSPACE) return null;
      if (tab.sleeping) return { entries: tab.sleeping.entries, index: tab.sleeping.index };
      const history = liveContents(tab)?.navigationHistory;
      try {
        const entries = history?.getAllEntries?.() ?? [];
        return entries.length ? { entries, index: history.getActiveIndex?.() ?? entries.length - 1 } : null;
      } catch { return null; }
    },
    getTabIdForWebContents: contents => [...tabs.values()].find(tab => tab.view?.webContents === contents)?.id ?? null,
    // Only tabs whose page is alive: a lost page has nothing to act on (it comes back when shown).
    getTabViews: () => order.filter(id => liveContents(tabs.get(id))).map(id => ({ id, view: tabs.get(id).view })),
    getActiveView: () => tabs.get(activeTabId)?.view ?? null
  };
}
