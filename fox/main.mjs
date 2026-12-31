import { createSwitchedInterval } from "./idle-timer.mjs";
import { app, BaseWindow, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, safeStorage, session, shell, WebContentsView, webContents as allWebContents, webFrameMain } from "electron";
import { ctx } from "./app-context.mjs";
import { shouldShowWelcome } from "./welcome.mjs";
import { createStartupFailureHandler } from "./startup-failure.mjs";
import { openWelcomeWindow, registerWelcome } from "./features/welcome-ui.mjs";
import { registerDefaultBrowser } from "./features/default-browser-ui.mjs";
import { openTargetsFromArgv, wantsNewWindow, wantsPage, wantsPrivateWindow, wantsQuit } from "./open-args.mjs";
import { buildJumpList } from "./jump-list.mjs";
import { frameFetcher } from "./frame-fetch.mjs";
import { createSiteIcons, hostKey } from "./jump-icons.mjs";
import { APP_USER_MODEL_ID, shortcutCandidates, stampShortcuts } from "./app-identity.mjs";
import { openPeek, registerPeek } from "./features/peek.mjs";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { chooseUserDataPath } from "./user-data.mjs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ACCENTS, accentCss, appearanceOf, captionColors, dimmedCaptionColors, pageBackground, validAppearance, windowBackground } from "./appearance.mjs";
import {
  barEntries, bookmarkQuery, deleteFolder, findDuplicates, folderTree, listFolders, mergeBookmarks, moveBookmarks, removeBookmarks, renameFolder, reorderBookmark, searchBookmarks, toggleBookmark, updateBookmark
} from "./bookmarks.mjs";
import { bookmarksFromProfile, exportBookmarksHtml, findBrowserProfiles, historyFromChromium, parseBookmarksHtml } from "./browser-import.mjs";
import { ANNOYANCE_LISTS, COOKIE_LISTS, createFilterListStore, parseFilterList, siteOf, wantedFilterLists } from "./content-blocker.mjs";
import { cookieMatchesSite, cookieRemovalUrl, originsForSite, siteFromUrl, SITE_STORAGES } from "./site-data.mjs";
import { createPopupMatcher } from "./popup-rules.mjs";
import { askingFrameUrl } from "./ad-engine.mjs";
import { buildInWorker, createAdEngineStore } from "./ad-engine-store.mjs";
import { createBlockerLoader } from "./blocker-loader.mjs";
import { problemReportUrl, SUPPORT_PAGE } from "./problem-report.mjs";
import { createPageStyles } from "./page-styles.mjs";
import { buildContextMenuTemplate } from "./context-menu.mjs";
import { AUTO_REFRESH_CHOICES, createAutoRefresher, refreshLabel, validRefreshSeconds } from "./auto-refresh.mjs";
import { imageSearchUrl, IMAGE_SEARCH_ENGINES, validImageSearchEngine } from "./image-search.mjs";
import { encodeQr, qrSvg } from "./qr.mjs";
import { cleanUserTags, setUserTag } from "./reddit-extras.mjs";
import { ARCHIVE_ERROR_KINDS, isMissingStatus, waybackUrl } from "./wayback.mjs";
import { buildCredentialFillScript, buildNewPasswordFillScript } from "./credential-fill.mjs";
import { createCredentialStore } from "./credential-store.mjs";
import { createDownloadManager, nameFromUrl, PRIVATE_PARTITION, safeFileName, uniqueSavePath } from "./downloads.mjs";
import { classifyMedia, clipboardDownloadUrl, COLLECT_LINKS_SCRIPT, createMediaLog, describeLinks, isGrabbable } from "./media-grabber.mjs";
import { classifyLoadError, httpsOnlyError, IGNORED_CODES } from "./error-pages.mjs";
import { hostResolverConfig, httpsUpgrade, SECURE_DNS, secureDnsPrefs } from "./privacy.mjs";
import { createHistoryStore } from "./history-store.mjs";
import { BACKUP_PARTS, createBackup, inspectBackup, pickSettings, readBackup, summarizeBackup } from "./backup.mjs";
import { createSuggestionService, shouldFetchSuggestions } from "./omnibox.mjs";
import { cleanKeywords, DEFAULT_KEYWORDS, fillTemplate, isSearchPage, keywordSearch, resolveInput, SEARCH_ENGINES, searchPrefs } from "./search-engines.mjs";
import { createTranslationService, detectLanguage, languageName, normalizeLanguage } from "./translation.mjs";
import { credentialsFromCsv, credentialsToCsv, generatePassword, loginDecision, passwordHealth } from "./passwords.mjs";
import { DEFAULT_SLEEP_MINUTES, pickTabsToSleepInWindows, shouldStayAwake, siteFor, SLEEP_AFTER_MINUTES } from "./memory-saver.mjs";
import { CAPTURE_SNAPSHOT, isSnapshot, restoreSnapshotScript } from "./page-snapshot.mjs";
import { createPermissionManager, PERMISSION_LABELS } from "./permissions.mjs";
import { createBrowserShortcutHandler, PAGE_FIRST_COMMANDS, SHORTCUTS } from "./keyboard-shortcuts.mjs";
import { createSessionStore, sessionFromState } from "./session-store.mjs";
import { createRecentlyClosed, pickReopen, shouldRememberClosedWindow } from "./recently-closed.mjs";
import { startPageOf } from "./start-page.mjs";
import { withFilmCovers } from "./ui/film-cover.mjs";
import { createHiddenFilms } from "./hidden-films.mjs";
import { createFilmMinutes } from "./film-minutes.mjs";
import { filmTimes, filmTitle } from "./ui/film-info.mjs";
import { createWatchProgress, progressKey } from "./watch-progress.mjs";
import {
  cleanUrl, DEFAULT_SPONSOR_CATEGORIES, HIDE_SHORTS_CSS, isYouTube, pickSegments, REJECT_COOKIES_SCRIPT,
  SPONSOR_CATEGORIES, YOUTUBE_QUALITIES, sponsorLookupUrl, sponsorSkipScript, validYouTubeQuality, youtubePlayerScript, youtubeVideoId
} from "./site-tools.mjs";
import { createSettingsStore } from "./settings-store.mjs";
import { startRemoteDebugging } from "./remote-debugging.mjs";
import { codingToolsState, registerCodingTools } from "./features/coding-tools-ui.mjs";
import { createTabManager, DEFAULT_WORKSPACE, GROUP_COLORS, PRIVATE_WORKSPACE, ZOOM_LEVELS } from "./tabs.mjs";
import { normalizeNavigationUrl } from "./url-policy.mjs";
import { isFromPage, senderIs } from "./ipc-guard.mjs";
import { createFoxWindow } from "./window.mjs";
import { createToastController } from "./toast-view.mjs";
import { boostSheets, canSquelch, refreshBoosts, registerBoosts, squelchAt } from "./features/boosts.mjs";
import { cleanBoosts } from "./boosts.mjs";
import { registerScreenshots, startScreenshot } from "./features/screenshots.mjs";
import { fillLoginShortcut, generatedPasswords, loginAttempts, loginOffers, loginPages, loginUsernames, loginsFor, offerLoginSave, originOfUrl, passwordSuggestions, refreshLoginIndex, registerPasswords, siteOfOrigin } from "./features/passwords.mjs";
import { contentsOfTab, noteDownload, pageLanguages, registerTranslation, translateSelection, translationAction, translationPrefs, translationStates, translationTokens, translationView } from "./features/translation.mjs";
import { bookmarksWindow, openBookmarkUrl, openBookmarksWindow, publishBookmarksSoon, registerBookmarksManager } from "./features/bookmarks-manager.mjs";
import { hadRecentClick, popupNoticeFor, registerPopupBlocker, watchTabNavigations, windowOpenGate } from "./features/popup-ui.mjs";
import { beginShieldPage, flushShield, openShieldWindow, recordShieldEvent, registerShield, resetShieldPage, shieldPage, startShield } from "./features/shield-ui.mjs";
import { networkTotal } from "./shield-stats.mjs";
import { browsingSessions, forgetEverywhere, historyWindow, openHistoryWindow, registerHistoryPage } from "./features/history-page.mjs";
import { archivedTabs, captureArchiveSafety, openArchiveWindow, registerTabArchive, startTabArchive, tidyTabs, trackArchiveDownload } from "./features/tab-archive-ui.mjs";
import { archiveHours } from "./tab-archive.mjs";
import { registerBackup } from "./features/backup-ui.mjs";
import { registerUpdates, restartToUpdate, startUpdates, updateSummary } from "./features/updates-ui.mjs";
import { otherDeviceTabsMenu, quitHeld, registerSync, startSync } from "./features/sync-ui.mjs";
import { PDF_VIEWER, interceptPdf, isOpeningPdf } from "./features/pdf-ui.mjs";
import { saveImage } from "./features/images-ui.mjs";
import { addPage as addToReadingList, readingListMenu } from "./features/reading-list-ui.mjs";
import { factCheckReady, loadFactCheckState, registerFactCheck, startFactCheck } from "./features/factcheck-ui.mjs";
import { registerVideoDownloader, stopVideoDownloads } from "./features/video-downloader.mjs";
import { canTryDownload, isVideoPageUrl, isVideoSite } from "./ytdlp.mjs";
import { planVideoDownload } from "./video-button.mjs";
import { cleanRedditFilters, isRedditHost, isYouTubeHost, oldRedditUrl, frameConfig, pageToolsConfig } from "./page-tools.mjs";
import { cleanSpeed, dislikeUrl, parseDislikeResponse, setChannelSpeed, validChannel, validVideoId, youtubeToolsConfig, YOUTUBE_TOOL_PREFS } from "./youtube-tools.mjs";
import { extensionActiveTabChanged, extensionMenuItems, extensionPartitionFor, extensionsInstalled, extensionTabCreated, isWebStoreDetailPage, registerExtensions, startExtensions, toolbarExtensions } from "./features/extensions-ui.mjs";
import { activePanel, addPanel, closePanelsFor, lastPanel, panelContentsIds, panelFavicons, panelWidth, panelsOf, registerPanels, showPanel, swapPanelWindow } from "./features/panels.mjs";
import { groupTabMenuItems, promptGroupName, registerTabGroups } from "./features/tab-groups-ui.mjs";
import { applySiteMute, pausedByFox, registerSound, releaseVisitedTabs, soundTabs, toggleMute, toggleSiteMute } from "./features/sound.mjs";
// Film mode (F): the video fills the whole window.
import { filmEscape, filmEscapeFromUi, filmState, filmTabsChanged, registerFilmMode, toggleFilmMode, wireFilmTab } from "./features/film-mode.mjs";
import { createEscapeTap } from "./silence.mjs";
import { registerCommandFilms, withBarChoice } from "./features/command-films.mjs";
import { refreshStartPages, registerStartPage, startPageData, startPageFor, withOpenChoice } from "./features/start-page.mjs";
import { applyAccentTo, applyAppearance, paintWindows, registerAppearance, setAppearance, showAppMenu } from "./features/appearance-ui.mjs";

import { focusState, startFocusService, registerFocus, interceptFocus, isFocusNavigation, quietFocusNotifications, focusCommand, refreshFocusPreferences } from "./features/focus-ui.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const APP_NAME = "Squelch Browser";
const ICON_PATH = join(here, "assets", process.platform === "win32" ? "squelch.ico" : "squelch-app.png");
// The name must be set before anything asks for userData: Electron fixes the profile folder the
// first time it is read, and without the name it would use the package's internal name.
app.setName(APP_NAME);
// The taskbar ties pinned shortcuts and the right-click menu to this ID (see app-identity.mjs).
if (process.platform === "win32" && app.isPackaged) app.setAppUserModelId(APP_USER_MODEL_ID);
// Chromium on Windows stops drawing windows it believes other windows cover. Desktop overlay tools
// (taskbar skins, tuning overlays) can fool it into treating visible Squelch windows as covered, so
// Settings and other windows opened blank. Squelch draws its windows whenever they're shown.
if (process.platform === "win32") app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
// An existing profile from before the rename stays where it is; see user-data.mjs.
{
  const keep = chooseUserDataPath({ currentUserData: app.getPath("userData"), appData: app.getPath("appData"), appName: APP_NAME, exists: existsSync });
  if (keep) app.setPath("userData", keep);
}
// One Squelch per profile: a second launch (a link or file Windows hands to Squelch) forwards its
// arguments to the running copy and quits. Targets that arrive before startup finishes wait in the queue.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) app.exit(0);
// `--quit` (sent by the installers before they replace files) asks the running copy to close
// cleanly. When nothing is running there is nothing to close: exit before any window or session work.
const quitOnly = gotSingleInstanceLock && wantsQuit(process.argv);
if (quitOnly) app.exit(0);
let startupDone = false;
const queuedOpenTargets = [];
// What kind of window the queued launch asked for (from the taskbar menu or a command line).
const queuedWindow = { private: false, fresh: false, page: null };
const queueLaunch = (argv, cwd) => {
  queuedOpenTargets.push(...openTargetsFromArgv(argv, cwd ? { cwd } : undefined));
  if (wantsPrivateWindow(argv)) queuedWindow.private = true;
  else if (wantsNewWindow(argv)) queuedWindow.fresh = true;
  queuedWindow.page = wantsPage(argv) ?? queuedWindow.page;
};
let fox;
let settingsWindow;
let tabManager;
let settingsStore;
let sessionStore;
let recentlyClosed = null;
let watchProgress = null; // where long videos were left (watch-progress.mjs)
// The minutes left on the tab of a playing film (film-minutes.mjs).
const filmMinutes = createFilmMinutes({
  push: () => { void publishBrowserState({ tabsOnly: true }); },
  hidden: () => cachedPageToolsSettings.prefs.hideViewing === true
});
let historyStore;
let newTabUrl = null;
let downloadManager;
let permissionManager;
let downloadsWindow = null;
let cachedMutedSites = [];
// HTTPS-only: the http:// address each tab was upgraded from, and sites allowed over HTTP.
const httpsUpgrades = new Map();
// HTTPS attempts already answered with the "not available" page; their late failures are ignored.
const settledUpgrades = new Map();
let httpsOnlyOn = true;
let httpExceptions = [];
let gpcOn = true;
let searchSettings = searchPrefs({});
let suggestionService = null;
// Page translation state: the page's language per webContents, what the toolbar shows per tab.
let translationService = null;
const mediaLog = createMediaLog();
const hiddenFilms = createHiddenFilms();
let filterListStore;
let contentBlocker = null;
let cookieListStore;
let cookieBlocker = null;
// Fanboy's Annoyance List, applied with the pop-up and overlay blocker.
let annoyanceListStore;
let annoyanceBlocker = null;
let blockerListsUpdatedAt = null;

let split = null;
let restoreSessionPref = true;
let credentialStore;

const UI_PREFS = Object.freeze({
  verticalTabs: false, showBookmarksBar: true, restoreSession: true, contentBlocking: true, memorySaver: true,
  cleanLinks: true, cookieBanners: true, cookieReject: true, sponsorBlock: true, youtubeMaxQuality: true,
  youtubeHideShorts: false, overlayBlocker: true, popupBlocker: true, checkSpelling: true, forceDark: false, offerPasswords: true, httpsOnly: true, gpc: true,
  sidebarCollapsed: false, autoHideToolbars: false, roundedFrame: true, pdfEditor: true, alwaysJpeg: true, videoButton: true,
  resumeVideos: true, continueWatching: true,
  fingerprintProtection: true, backspaceBack: true, videoSpeed: true, scrollToTop: true, peek: true,
  redditOldRedirect: false, redditHidePromoted: true, redditNeverEnding: true, redditKeyboard: true, redditExpandos: true, redditUserTags: true, redditCommentNav: true,
  waybackOffer: true, imageSearch: true, pageQr: true, jsonViewer: true, autoRefreshMenu: true, autoPip: true, tabPreviews: true, searchSuggestions: true, jumpListFrequent: true, jumpListClosed: true,
  filmMode: true,
  hideViewing: false, // no film titles, covers or places on the start page and in the command bar
  ...YOUTUBE_TOOL_PREFS
});
// Fingerprint protection's per-session secret: sites get new random-looking values each launch.
const PAGE_TOOLS_SESSION = randomUUID();
let cachedPageToolsSettings = { prefs: {}, blockerAllowlist: [], popupAllowlist: [], redditFilters: {}, redditTags: {}, imageSearchEngine: "lens" };
// The video speed chosen on each site this session (the controller starts there next time).
const videoSpeeds = new Map();
const YOUTUBE_SPEEDS = Object.freeze([1, 1.25, 1.5, 1.75, 2]);
// The default quality; before the drop-down existed, "always highest" was a checkbox (on by default).
const youtubeQualityOf = settings => validYouTubeQuality(settings?.youtubeQuality) ?? "auto";

// The zoom new pages start at (Ctrl+0 returns here). Kept in memory so tabs read it without a disk load.
let defaultZoom = 1;
const defaultZoomOf = settings => (ZOOM_LEVELS.includes(settings?.defaultZoom) ? settings.defaultZoom : 1);

function uiPrefs(settings) {
  const saved = settings?.ui ?? {};
  return Object.fromEntries(Object.entries(UI_PREFS).map(([name, fallback]) =>
    [name, typeof saved[name] === "boolean" ? saved[name] : fallback]));
}

async function setDefaultZoom(zoom) {
  await settingsStore.patch({ defaultZoom: zoom });
  defaultZoom = zoom;
}

async function setUiPref(name, value) {
  if (!Object.hasOwn(UI_PREFS, name) || typeof value !== "boolean") return { ok: false };
  await settingsStore.update("ui", ui => ({ ...uiPrefs({ ui }), [name]: value }));
  if (name === "jumpListFrequent" || name === "jumpListClosed") void updateJumpList();
  if (name === "continueWatching") newTabUrl = await newTabPageUrl();
  if (name === "peek") {
    cachedPageToolsSettings.prefs.peek = value;
    if (!value) for (const win of browserWindows) win.peek?.close();
  }
  if (["contentBlocking", "cleanLinks", "cookieBanners", "pdfEditor", "overlayBlocker"].includes(name)) await refreshBlockerSettings();
  // Turning a protection on can need its lists, which were not downloaded while it was off.
  if (value && ["contentBlocking", "cookieBanners", "overlayBlocker", "popupBlocker"].includes(name)) void loadContentBlocker().catch(() => {});
  if (name === "checkSpelling") applySpelling(value);
  if (name === "overlayBlocker") cachedPageToolsSettings.prefs.overlayBlocker = value;
  if (["httpsOnly", "gpc"].includes(name)) await applyPrivacySettings();
  if (name === "roundedFrame") await applyAppearance();
  if (name === "restoreSession") {
    restoreSessionPref = value;
    saveSession();
  }
  await publishBrowserState();
  return { ok: true };
}

function toast(message) {
  if (fox && !fox.uiView.webContents.isDestroyed()) fox.uiView.webContents.send("fox:toast", String(message).slice(0, 120));
}

// For notices at launch: the browser UI is still loading then, and a toast sent before its page has
// run would be dropped.
function toastWhenLoaded(message) {
  const contents = fox?.uiView.webContents;
  if (contents && !contents.isDestroyed() && contents.isLoading()) contents.once("did-finish-load", () => toast(message));
  else toast(message);
}

async function toggleActiveBookmark() {
  const { activeTabId, tabs } = tabManager.getState();
  const tab = tabs.find(item => item.id === activeTabId);
  if (!tab?.url) return { ok: false, error: "Open a page before bookmarking." };
  let result;
  await settingsStore.update("bookmarks", bookmarks => {
    result = toggleBookmark(bookmarks ?? [], tab.url, tab.title);
    return result.bookmarks;
  });
  await publishBrowserState();
  return { ok: true, saved: result.saved, id: result.saved ? result.bookmarks.at(-1).id : null };
}

function copyActiveUrl() {
  const { activeTabId, tabs } = tabManager.getState();
  const url = tabs.find(item => item.id === activeTabId)?.url;
  if (!url) return { ok: false, error: "Nothing to copy on a new tab." };
  clipboard.writeText(url);
  return { ok: true };
}

function zoomActive(direction) {
  const { activeTabId } = tabManager.getState();
  const level = activeTabId ? tabManager.zoomTab(activeTabId, direction) : null;
  if (level) toast(`Zoom ${Math.round(level * 100)}%`);
}

function showContextMenu(contents, params, { page }) {
  const tabId = tabManager.getTabIdForWebContents(contents);
  const tab = tabManager.getState().tabs.find(item => item.id === tabId);
  const template = buildContextMenuTemplate(params, { page, peek: page && cachedPageToolsSettings.prefs.peek !== false, canGoBack: tab?.canGoBack, canGoForward: tab?.canGoForward, searchName: searchSettings.engine.name,
    archive: page && cachedPageToolsSettings.prefs.waybackOffer !== false,
    imageSearch: cachedPageToolsSettings.prefs.imageSearch !== false ? cachedPageToolsSettings.imageSearchEngine : null,
    qr: page && cachedPageToolsSettings.prefs.pageQr !== false, squelch: page && canSquelch(contents) }, {
    viewArchived: url => { const target = waybackUrl(url ?? contents.getURL()); if (target) tabManager.createTab(target, { openerId: tabId }); },
    searchImage: (engine, image) => { const target = imageSearchUrl(engine, image); if (target) tabManager.createTab(target, { openerId: tabId }); },
    showQr: url => { showQrWindow(url ?? contents.getURL()); },
    openPeek: url => openPeek(currentWindow, url),
    openTab: url => tabManager.createTab(url, { background: true, openerId: tabId }),
    openPrivate: isPrivateTab(tabId) ? null : url => openPrivate(url),
    copyText: text => clipboard.writeText(text),
    copyImageAt: (x, y) => contents.copyImageAt?.(x, y),
    saveImage: (url, format) => { void saveImage(contents, url, format); },
    search: text => tabManager.createTab(fillTemplate(searchSettings.engine.url, text.slice(0, 500)), { openerId: tabId }),
    edit: command => contents[command]?.(),
    back: () => tabManager.goBack(tabId),
    forward: () => tabManager.goForward(tabId),
    reload: () => tabManager.reload(tabId),
    find: () => { void runCommand("find"); },
    reader: () => { void openReader(tabId); },
    downloadLink: url => {
      const workspaceId = tabManager.getState().tabs.find(tab => tab.id === tabId)?.workspaceId;
      const added = downloadManager.add({ url, referrer: contents.getURL(), partition: partitionFor(workspaceId) ?? null, isPrivate: workspaceId === PRIVATE_WORKSPACE });
      if (added) toast(`Downloading ${added.fileName}`);
    },
    downloadAllLinks: () => { void collectLinks(tabId); },
    factCheck: text => { void startFactCheck(tabId, text ? { claim: text } : {}); },
    addToReadingList: (url, title) => { void addToReadingList(url ?? contents.getURL(), title ?? contents.getTitle()); },
    downloadVideo: url => { fox.uiView.webContents.send("fox:video-open", url ?? ""); },
    translateSelection: text => { void translateSelection(contents, text); },
    translatePage: () => { void translationAction(tabId, "translate"); },
    screenshot: () => { void startScreenshot(); },
    pictureInPicture: (x, y) => { void pictureInPicture(contents, x, y); },
    replaceMisspelling: word => contents.replaceMisspelling(word),
    addToDictionary: word => contents.session.addWordToSpellCheckerDictionary(word),
    squelchThis: (x, y) => { void squelchAt(contents, x, y); }
  });
  // Items extensions add with chrome.contextMenus.
  const extensionItems = page ? extensionMenuItems(contents, params) : [];
  if (extensionItems.length) template.push({ type: "separator" }, ...extensionItems);
  if (template.length) Menu.buildFromTemplate(template).popup({ window: fox.window });
}

function publishPermissions(list) {
  if (fox?.uiView.webContents.isDestroyed?.() !== false) return;
  fox.uiView.webContents.send("fox:permissions", list.map(item => ({
    ...item, labels: item.keys.map(key => PERMISSION_LABELS[key] ?? key)
  })));
}

const blockerSettingsListeners = new Set();
async function refreshBlockerSettings() {
  await refreshFocusPreferences();
  await Promise.all([...blockerSettingsListeners].map(listener => listener()));
}

let statePublishTimer = null;
// The taskbar menu (Windows jump list) follows closed tabs and history a few seconds behind.
let jumpListTimer = null;
let jumpListShown = "";
function scheduleJumpList(delay = 3000) {
  if (process.platform !== "win32" || jumpListTimer) return;
  jumpListTimer = setTimeout(() => {
    jumpListTimer = null;
    void updateJumpList();
  }, delay);
}
const jumpIconFile = name => join(here, "assets", "jump", `${name}.ico`);
const JUMP_TASK_ICONS = Object.fromEntries([["--new-window", "new-window"], ["--private", "private"], ["--downloads", "downloads"], ["--history", "history"]]
  .map(([flag, name]) => [flag, jumpIconFile(name)]).filter(([, path]) => existsSync(path)));
let siteIcons = null;
// Turns fetched image bytes into bitmaps of the given sizes. Electron reads .ico files only from disk.
function decodeIcon(bytes, sizes) {
  let image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty() && bytes.length > 4 && bytes.readUInt32LE(0) === 0x00010000) {
    const scratch = join(app.getPath("temp"), `squelch-icon-${process.pid}.ico`);
    writeFileSync(scratch, bytes);
    image = nativeImage.createFromPath(scratch);
    rmSync(scratch, { force: true });
  }
  if (image.isEmpty()) return null;
  return sizes.map(size => ({ size, bgra: image.resize({ width: size, height: size, quality: "best" }).toBitmap() }));
}
async function fetchIconBytes(url) {
  const response = await session.defaultSession.fetch(url, { redirect: "follow" });
  if (!response.ok || /^text\/html/iu.test(response.headers.get("content-type") ?? "")) return null;
  return Buffer.from(await response.arrayBuffer());
}
// The address bar's text for a tab showing a file on this computer: the file's address, or for the
// PDF editor showing a local file, that file. Squelch's own pages (the new tab page, the PDF editor
// on a web PDF) return null and keep their usual address.
const appFilesRoot = pathToFileURL(here).href;
function localFileAddress(destination) {
  if (typeof destination !== "string" || !/^file:/iu.test(destination)) return null;
  const viewer = `${PDF_VIEWER()}#src=`;
  if (destination.startsWith(viewer)) {
    try {
      const source = decodeURIComponent(destination.slice(viewer.length));
      return /^file:/iu.test(source) ? source : null;
    } catch {
      return null;
    }
  }
  return isOwnPage(destination) ? null : destination;
}
// One of Squelch's own pages (its app files), which only Squelch itself loads into a tab.
function isOwnPage(destination) {
  const root = `${appFilesRoot.replace(/\/$/u, "")}/`.toLowerCase();
  return typeof destination === "string" && destination.toLowerCase().startsWith(root);
}
let jumpListBusy = false;
async function updateJumpList() {
  if (process.platform !== "win32" || !historyStore || !settingsStore) return;
  if (jumpListBusy) { scheduleJumpList(); return; }
  jumpListBusy = true;
  try { await refreshJumpList(); } finally { jumpListBusy = false; }
}
async function refreshJumpList() {
  const prefs = uiPrefs(await settingsStore.load());
  // Private windows keep their own closed-tab lists, and their pages are never in history.
  const closed = [...browserWindows].filter(win => !win.isPrivate && !win.closed && win.tabManager)
    .flatMap(win => win.tabManager.listClosedTabs()).sort((a, b) => b.closedAt - a.closedAt);
  let removed = [];
  try { removed = app.getJumpListSettings().removedItems ?? []; } catch { /* not available */ }
  const options = { exe: process.execPath, frequent: historyStore.recent(15), closed, showFrequent: prefs.jumpListFrequent, showClosed: prefs.jumpListClosed, removed, taskIcons: JUMP_TASK_ICONS };
  // Each listed site gets its own icon, from the icon an open tab of that site uses when there is one.
  siteIcons ??= createSiteIcons({ dir: join(app.getPath("userData"), "Jump List Icons"), fetchImage: fetchIconBytes, decode: decodeIcon });
  const favicons = new Map();
  for (const win of browserWindows) {
    if (win.isPrivate || win.closed || !win.tabManager) continue;
    for (const tab of win.tabManager.getState().tabs) if (tab.favicon && hostKey(tab.url)) favicons.set(hostKey(tab.url), tab.favicon);
  }
  const shownUrls = buildJumpList(options).filter(category => category.type === "custom").flatMap(category => category.items.map(item => item.description));
  const iconPaths = new Map(await Promise.all(shownUrls.map(async url => [url, await siteIcons.iconFor(url, favicons.get(hostKey(url))).catch(() => null)])));
  const globe = jumpIconFile("site");
  const categories = buildJumpList({ ...options, siteIcon: url => iconPaths.get(url) ?? (existsSync(globe) ? globe : null) });
  const shown = JSON.stringify(categories);
  if (shown === jumpListShown) return;
  jumpListShown = shown;
  try {
    // Windows refuses site lists when "Show recently opened items" is off; the tasks still go in.
    if (app.setJumpList(categories) !== "ok") app.setJumpList(categories.filter(category => category.type === "tasks"));
  } catch { /* the taskbar menu is optional */ }
}

function scheduleStatePublish() {
  scheduleJumpList();
  if (statePublishTimer) return;
  statePublishTimer = setTimeout(() => {
    statePublishTimer = null;
    void publishBrowserState();
  }, 400);
}

// The saved lists are put to use first; downloads follow in the background and are swapped in.
let blockerLoader = null;
function useBlocker(name, blocker) {
  if (name === "filters") {
    contentBlocker = blocker;
    blockerListsUpdatedAt = new Date().toISOString();
  } else if (name === "cookies") cookieBlocker = blocker;
  else annoyanceBlocker = blocker;
  // Pages that opened before these lists were ready get their hiding styles now.
  for (const win of browserWindows) {
    for (const { view } of win.tabManager?.getTabViews() ?? []) if (view?.webContents) void pageStyles.refresh(view.webContents).catch(() => {});
  }
}
// The ad lists with their full engine. "simpleAdBlocker": true in settings.json goes back to the simple rules
// (whole hosts only) after a restart, in case the engine breaks a site.
function createFullFilterStore() {
  const folders = { directory: join(app.getPath("userData"), "filter-lists"), bundled: join(here, "filter-lists") };
  const full = createAdEngineStore({
    lists: filterListStore, directory: folders.directory, build: buildInWorker(folders),
    onBuilt: blocker => {
      useBlocker("filters", blocker);
      void publishBrowserState();
    }
  });
  return { ...full, load: async () => ((await settingsStore.load()).simpleAdBlocker === true ? filterListStore : full).load() };
}
async function loadContentBlocker({ update = false } = {}) {
  blockerLoader ??= createBlockerLoader({
    stores: { filters: createFullFilterStore(), cookies: cookieListStore, annoyances: annoyanceListStore },
    // Nothing is downloaded for a protection that is off (a person pressing "Update lists now" gets all).
    wanted: async () => wantedFilterLists(uiPrefs(await settingsStore.load())),
    onLoaded: useBlocker,
    onSettled: () => publishBrowserState()
  });
  await blockerLoader.load({ update });
  return Boolean(contentBlocker);
}

// Pop-up rules from the filter lists (and, in end-to-end tests only, from FOX_E2E_POPUP_RULES).
const testPopupMatcher = process.env.FOX_E2E_OUT && process.env.FOX_E2E_POPUP_RULES
  ? createPopupMatcher(parseFilterList(process.env.FOX_E2E_POPUP_RULES).popups, { siteOf })
  : null;
const popupMatchers = () => [contentBlocker?.popupMatcher, annoyanceBlocker?.popupMatcher, cookieBlocker?.popupMatcher, testPopupMatcher].filter(Boolean);

async function toggleSiteBlocking(tabId) {
  const tab = tabManager.getState().tabs.find(item => item.id === tabId);
  let site = "";
  try { site = siteOf(new URL(tab?.url).hostname); } catch { return { ok: false }; }
  let nowBlocking = false;
  await settingsStore.update("blockerAllowlist", saved => {
    const allowlist = new Set(saved ?? []);
    nowBlocking = allowlist.has(site);
    if (nowBlocking) allowlist.delete(site);
    else allowlist.add(site);
    return [...allowlist].sort();
  });
  await refreshBlockerSettings();
  toast(nowBlocking ? `Blocking ads and trackers on ${site}` : `Ads and trackers allowed on ${site}`);
  tabManager.reload(tabId);
  await publishBrowserState();
  return { ok: true, blocking: nowBlocking };
}

// "Always allow" on the pop-up notice: the site's pop-ups (and overlays) are left alone from now on.
async function allowPopupsOn(site) {
  if (!site) return false;
  const { popupAllowlist } = await settingsStore.update("popupAllowlist", saved => [...new Set([...(saved ?? []), site])].sort());
  cachedPageToolsSettings = { ...cachedPageToolsSettings, popupAllowlist: [...popupAllowlist] };
  await refreshBlockerSettings();
  toast(`Pop-ups allowed on ${site}`);
  return true;
}

// "Allow pop-ups on this site": the overlay blocker (and Fanboy's Annoyance List) leave the site alone.
async function togglePopupAllowed(tabId) {
  const tab = tabManager.getState().tabs.find(item => item.id === tabId);
  let site = "";
  try { site = siteOf(new URL(tab?.url).hostname); } catch { return { ok: false }; }
  if (!site) return { ok: false };
  let nowAllowed = false;
  const { popupAllowlist } = await settingsStore.update("popupAllowlist", saved => {
    const allowlist = new Set(saved ?? []);
    nowAllowed = !allowlist.has(site);
    if (nowAllowed) allowlist.add(site);
    else allowlist.delete(site);
    return [...allowlist].sort();
  });
  cachedPageToolsSettings = { ...cachedPageToolsSettings, popupAllowlist: [...popupAllowlist] };
  await refreshBlockerSettings();
  toast(nowAllowed ? `Pop-ups allowed on ${site}` : `Blocking pop-ups and overlays on ${site}`);
  await publishBrowserState();
  return { ok: true, allowed: nowAllowed };
}

// Clears cookies and origin storage for one tab's site only, using that tab's own session
// (default, workspace, or private) and never calling session.clearCache() globally.
async function clearSiteData(tabId) {
  const view = tabManager.getTabViews().find(item => item.id === tabId)?.view;
  const contents = view?.webContents;
  if (!contents || contents.isDestroyed()) return { ok: false };
  const tab = tabManager.allTabs().find(item => item.id === tabId);
  const url = contents.getURL() || tab?.url || "";
  const site = siteFromUrl(url);
  if (!site) return { ok: false };
  const targetSession = contents.session;
  const cookies = await targetSession.cookies.get({});
  const matchedCookieHosts = [];
  let cookiesRemoved = 0;
  for (const cookie of cookies) {
    if (!cookieMatchesSite(cookie.domain, site)) continue;
    const removeUrl = cookieRemovalUrl(cookie);
    if (!removeUrl) continue;
    matchedCookieHosts.push(cookie.domain);
    try {
      await targetSession.cookies.remove(removeUrl, cookie.name);
      cookiesRemoved++;
    } catch {
      // Keep clearing remaining cookies if one entry fails.
    }
  }
  // Subdomains that set no cookies still keep storage (app.example.com's IndexedDB, say). Electron
  // can't list origins with storage, so gather every address Squelch knows of in this site: pages
  // and frames open in this session, running service workers, and the browsing history.
  const knownUrls = [];
  for (const { view: other } of tabManager.getTabViews()) {
    const page = other?.webContents;
    if (!page || page.isDestroyed() || page.session !== targetSession) continue;
    try { knownUrls.push(...page.mainFrame.framesInSubtree.map(frame => frame.url)); } catch { knownUrls.push(page.getURL()); }
  }
  try { knownUrls.push(...Object.values(targetSession.serviceWorkers.getAllRunning()).map(worker => worker.scope)); } catch { /* none running */ }
  if (targetSession !== session.fromPartition(PRIVATE_PARTITION)) knownUrls.push(...historyStore.exportEntries().map(entry => entry.url));
  for (const origin of originsForSite(url, [...matchedCookieHosts, ...knownUrls])) {
    try {
      await targetSession.clearStorageData({ origin, storages: [...SITE_STORAGES] });
    } catch {
      // Keep clearing remaining origins if one fails.
    }
  }
  tabManager.reload(tabId);
  toast(`Cleared ${site}'s data`);
  return { ok: true, site, cookiesRemoved };
}

// Spell checking, on the default session and every workspace and private session that has been set up.
let spellCheckOn = true;
const spellSessions = new Set();
function applySpelling(enabled) {
  spellCheckOn = enabled !== false;
  for (const target of spellSessions) {
    try { target.setSpellCheckerEnabled(spellCheckOn); } catch { /* session already closed */ }
  }
}

// Applies Squelch's permission and download rules to a browsing session.
const configuredSessions = new WeakSet();
// The partition name of each workspace and private session (the default session has none).
const sessionPartitions = new WeakMap();
// Link previews (Peek) and web panels are pages too: blocking, link cleaning, HTTPS-only and Focus apply
// to them as to tabs.
const isPeekContents = contents => [...browserWindows].some(win => win.peek?.owns(contents));
const isPanelContents = contents => Boolean(contents && panelContentsIds.has(contents.id));
const isPageContents = contents => Boolean(contents && (tabManager?.getTabIdForWebContents(contents) || isPeekContents(contents) || isPanelContents(contents)));
function setupSession(target) {
  if (configuredSessions.has(target)) return;
  configuredSessions.add(target);
  spellSessions.add(target);
  try { target.setSpellCheckerEnabled(spellCheckOn); } catch { /* spell checker unavailable */ }
  target.registerPreloadScript?.({ type: "frame", id: "fox-logins", filePath: join(here, "preload-logins.cjs") });
  target.registerPreloadScript?.({ type: "frame", id: "fox-translate", filePath: join(here, "preload-translate.cjs") });
  target.registerPreloadScript?.({ type: "frame", id: "fox-boosts", filePath: join(here, "preload-boosts.cjs") });
  target.registerPreloadScript?.({ type: "frame", id: "fox-page-tools", filePath: join(here, "preload-page-tools.cjs") });
  target.registerPreloadScript?.({ type: "frame", id: "fox-peek", filePath: join(here, "preload-peek.cjs") });
  target.registerPreloadScript?.({ type: "frame", id: "squelch-youtube", filePath: join(here, "preload-youtube.cjs") });
  target.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission === "notifications" && quietFocusNotifications()) return callback(false);
    // Web panels (messengers) ask like tabs do; the answer is kept per site in Settings > Site permissions.
    const isPage = Boolean(tabManager?.getTabIdForWebContents(contents)) || isPanelContents(contents);
    if (!isPage) return callback(permission === "fullscreen" || permission === "clipboard-sanitized-write");
    // A tab's notification request needs a real click just before it (the page tools report clicks while the
    // pop-up blocker is on). The click report travels on another channel, so it gets a moment to arrive.
    const needsClick = permission === "notifications" && !isPanelContents(contents) && cachedPageToolsSettings.prefs.popupBlocker !== false;
    const gesture = !needsClick ? Promise.resolve(undefined)
      : hadRecentClick(contents.id) ? Promise.resolve(true)
        : new Promise(resolve => setTimeout(() => resolve(!contents.isDestroyed() && hadRecentClick(contents.id)), 200));
    void gesture.then(clicked => permissionManager.request({ contentsId: contents.id, url: contents.getURL(), permission, details, gesture: clicked })).then(callback);
  });
  target.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
    !(permission === "notifications" && quietFocusNotifications()) &&
    Boolean(contents && (tabManager?.getTabIdForWebContents(contents) || isPanelContents(contents))) && permissionManager.check(requestingOrigin, permission, details));
  let blockerAllowlist = [];
  let blockingOn = true;
  let cleanLinksOn = true;
  let cookieBannersOn = true;
  let overlayBlockerOn = true;
  let pdfEditorOn = true;
  let popupAllowlist = [];
  const refreshBlockerSettings = () => settingsStore.load().then(settings => {
    const prefs = uiPrefs(settings);
    blockerAllowlist = settings.blockerAllowlist ?? [];
    blockingOn = prefs.contentBlocking;
    cleanLinksOn = prefs.cleanLinks;
    cookieBannersOn = prefs.cookieBanners;
    overlayBlockerOn = prefs.overlayBlocker;
    popupAllowlist = settings.popupAllowlist ?? [];
    pdfEditorOn = prefs.pdfEditor;
  });
  void refreshBlockerSettings();
  blockerSettingsListeners.add(refreshBlockerSettings);
  target.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] }, (details, callback) => {
    if (!isPageContents(details.webContents)) return callback({});
    // At startup a page waits, for a short limited time, until the saved filter lists are in use.
    const hold = blockingOn || cookieBannersOn || overlayBlockerOn ? blockerLoader?.hold() : null;
    if (!hold) return judgeRequest(details, callback);
    void hold.then(() => {
      if (!details.webContents || details.webContents.isDestroyed()) return callback({ cancel: true });
      judgeRequest(details, callback);
    }).catch(() => callback({}));
  });
  const judgeRequest = (details, callback) => {
    const contents = details.webContents;
    if (details.resourceType === "mainFrame" && interceptFocus(contents, details.url)) return callback({ cancel: true });
    // Clean links: page loads go straight to the address without tracking parameters.
    if (details.resourceType === "mainFrame") {
      const oldReddit = cachedPageToolsSettings.prefs.redditOldRedirect && details.method === "GET" ? oldRedditUrl(details.url) : null;
      if (oldReddit) return callback({ redirectURL: oldReddit });
      const cleaned = cleanLinksOn && details.method === "GET" ? cleanUrl(details.url) : details.url;
      // HTTPS-only: try the secure address first; if the site has none, Squelch explains and offers HTTP.
      const secure = httpsOnlyOn && details.method === "GET" ? httpsUpgrade(cleaned, httpExceptions) : null;
      if (secure) {
        const upgrade = { https: secure, http: cleaned, responded: false };
        httpsUpgrades.set(contents.id, upgrade);
        // Like Chrome's HTTPS-First: a secure address that says nothing for 6 seconds counts as unavailable.
        setTimeout(() => {
          if (httpsUpgrades.get(contents.id) !== upgrade || upgrade.responded || contents.isDestroyed()) return;
          contents.stop();
          showErrorPage(contents, -118, secure);
        }, 6000);
        return callback({ redirectURL: secure });
      }
      return callback(cleaned !== details.url ? { redirectURL: cleaned } : {});
    }
    const pageUrl = contents.getURL();
    let site = "";
    try { site = siteOf(new URL(pageUrl).hostname); } catch { /* not a web page */ }
    const request = { url: details.url, pageUrl, resourceType: details.resourceType };
    const category = blockingOn && contentBlocker && site && !blockerAllowlist.includes(site)
      ? contentBlocker.judge({ ...request, frameUrl: askingFrameUrl(details) }).category : null;
    const consent = cookieBannersOn && cookieBlocker && site && !blockerAllowlist.includes(site) && cookieBlocker.shouldBlock(request);
    // Fanboy's Annoyance List requests (pop-up and newsletter scripts), under the overlay blocker's switch.
    const annoyance = !category && !consent && overlayBlockerOn && annoyanceBlocker && site && !popupAllowlist.includes(site) &&
      !blockerAllowlist.includes(site) && annoyanceBlocker.shouldBlock(request);
    if (!category && !consent && !annoyance) return callback({});
    recordShieldEvent(contents.id, category || (annoyance ? "ads" : "consent"), new URL(details.url).hostname, target === session.fromPartition(PRIVATE_PARTITION));
    scheduleStatePublish();
    callback({ cancel: true });
  };
  // PDFs open in Squelch's PDF editor (pdf.js) instead of Chromium's read-only viewer.
  target.webRequest.onHeadersReceived({ urls: ["http://*/*", "https://*/*"] }, (details, callback) => {
    callback(interceptPdf(details, pdfEditorOn) ? { cancel: true } : {});
  });
  // Global Privacy Control: the Sec-GPC header on every request while the setting is on.
  target.webRequest.onBeforeSendHeaders({ urls: ["http://*/*", "https://*/*"] }, (details, callback) => {
    if (!gpcOn) return callback({});
    callback({ requestHeaders: { ...details.requestHeaders, "Sec-GPC": "1" } });
  });
  if (gpcOn) target.registerPreloadScript?.({ type: "frame", id: "fox-gpc", filePath: join(here, "preload-gpc.cjs") });
  target.on("will-download", (_event, item, contents) => {
    trackArchiveDownload(contents, item);
    const url = item.getURLChain?.().at(-1) ?? item.getURL();
    // Which profile the download belongs to comes from the session it started in, so a download from
    // a link preview or any other page that isn't a tab still keeps a private window's privacy.
    const partition = sessionPartitions.get(target) ?? null;
    const isPrivate = partition === PRIVATE_PARTITION;
    // "Refresh address": a download that stands in for an expired one gives it its new link.
    const refreshed = /^https?:/u.test(url) ? downloadManager.catchRefresh({
      url, fileName: item.getFilename(), total: item.getTotalBytes?.() ?? -1, referrer: contents?.getURL?.() ?? "", partition, isPrivate
    }) : null;
    if (refreshed) {
      item.cancel();
      toast(refreshed.restarted
        ? `Squelch picked up the new address for ${refreshed.download.fileName} and is restarting it`
        : `Squelch picked up the new address and resumed ${refreshed.download.fileName}`);
      return;
    }
    const savePath = downloadManager.reservePath(url, safeFileName(item.getFilename()));
    fox?.uiView.webContents.send("fox:downloads-started");
    const canRefetch = /^https?:/u.test(url) && downloadSettings().takeOverBrowserDownloads;
    if (!canRefetch) {
      // Setting the path now keeps Chromium from showing its own Save dialog.
      toast(`Downloading ${downloadManager.trackBrowserItem(item, savePath, { isPrivate }).fileName}`);
      return;
    }
    // While Squelch decides, Chromium writes to a staging file so it can never touch Squelch's file.
    const stagedPath = join(app.getPath("userData"), "download-staging", `${randomUUID()}.download`);
    mkdirSync(dirname(stagedPath), { recursive: true });
    item.setSavePath(stagedPath);
    item.pause();
    void downloadManager.takeOver(item, { url, savePath, partition, referrer: contents?.getURL?.() ?? "" })
      .then(taken => {
        if (taken) {
          item.cancel();
          toast(`Downloading ${taken.fileName}`);
        } else {
          item.resume();
          toast(`Downloading ${downloadManager.trackBrowserItem(item, savePath, { stagedPath, isPrivate }).fileName}`);
        }
      });
  });
  // Media grabber: notice video/audio files and HLS streams that pages play.
  target.webRequest.onResponseStarted({ urls: ["http://*/*", "https://*/*"] }, details => {
    const contents = details.webContents;
    if (!contents || contents.isDestroyed()) return;
    // A secure address that answered is not "unavailable" (link previews get the HTTPS upgrade too).
    if (details.resourceType === "mainFrame" && httpsUpgrades.has(contents.id)) httpsUpgrades.get(contents.id).responded = true;
    if (!tabManager?.getTabIdForWebContents(contents)) return;
    const media = classifyMedia({ ...details, pageUrl: contents.getURL() });
    // The referrer is the frame that played it (a player embedded from another site often needs that).
    const via = details.frame ? { processId: details.frame.processId, routingId: details.frame.routingId } : null;
    if (media && mediaLog.add(contents.id, { ...media, pageTitle: contents.getTitle(), referrer: details.frame?.url || contents.getURL(), via })) scheduleStatePublish();
  });
}

const READER_PAGE = () => pathToFileURL(join(here, "ui", "reader.html")).href;
const readerArticles = new Map();
let readabilitySource = "";
let readerableSource = "";
const readableContents = new Set();
// Pages that stopped responding (contents ids). Their tab is marked and, when it's on screen, the
// browser UI offers a reload; a page hanging in the background never interrupts with a dialog.
const unresponsiveContents = new Set();

// Shows the reader button only on pages that look like articles (Firefox's check).
async function checkReaderable(contents) {
  readableContents.delete(contents.id);
  if (contents.isDestroyed() || !/^https?:/u.test(contents.getURL())) return;
  if (!readerableSource) readerableSource = await readFile(join(here, "vendor", "readability", "Readability-readerable.js"), "utf8");
  try {
    const readable = await contents.executeJavaScriptInIsolatedWorld(1004, [{ code: `${readerableSource}\n;isProbablyReaderable(document)` }]);
    if (readable === true) readableContents.add(contents.id);
  } catch {
    // Page navigated or closed meanwhile.
  }
  scheduleStatePublish();
}

const EXTRACT_ARTICLE = `(() => {
  const article = new Readability(document.cloneNode(true), { charThreshold: 400 }).parse();
  return article && article.length > 400
    ? { title: article.title, byline: article.byline, siteName: article.siteName, content: article.content, length: article.length, text: article.textContent }
    : null;
})()`;

// The page's article as Readability sees it (title, site, HTML and plain text), or null.
async function extractArticle(contents) {
  if (!readabilitySource) readabilitySource = await readFile(join(here, "vendor", "readability", "Readability.js"), "utf8");
  try {
    // One script: with several, Electron returns the first script's value, not the last.
    return await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: `${readabilitySource}\n;${EXTRACT_ARTICLE}` }]);
  } catch {
    return null;
  }
}

async function openReader(tabId) {
  const tab = tabManager.getState().tabs.find(item => item.id === tabId);
  const contents = tabManager.getTabViews().find(item => item.id === tabId)?.view.webContents;
  if (!tab?.url || !contents || !/^https?:/u.test(contents.getURL())) {
    toast("Reader view works on web pages");
    return false;
  }
  if (!readabilitySource) readabilitySource = await readFile(join(here, "vendor", "readability", "Readability.js"), "utf8");
  let article = null;
  try {
    // One script: with several, Electron returns the first script's value, not the last.
    article = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: `${readabilitySource}\n;${EXTRACT_ARTICLE}` }]);
  } catch {
    article = null;
  }
  if (!article?.content) {
    toast("Reader view isn't available for this page");
    return false;
  }
  const token = randomUUID();
  readerArticles.set(token, { ...article, url: contents.getURL() });
  setTimeout(() => readerArticles.delete(token), 120_000);
  void contents.loadURL(`${READER_PAGE()}#${token}`);
  return true;
}

// Tab hover previews: a small picture of each tab, taken while it's the visible one (hidden tabs
// can't be photographed), kept in memory only.
const tabPreviews = new Map(); // tab id -> JPEG data URL
async function captureTabPreview(win, id) {
  const contents = win.tabManager.getTabViews().find(item => item.id === id)?.view?.webContents;
  if (!contents || contents.isDestroyed() || win.tabManager.getState().activeTabId !== id || !/^https?:/u.test(contents.getURL())) return;
  if (win.tabManager.getState().tabs.find(tab => tab.id === id)?.workspaceId === PRIVATE_WORKSPACE) return;
  try {
    const image = await contents.capturePage();
    if (image.isEmpty()) return;
    tabPreviews.set(id, `data:image/jpeg;base64,${image.resize({ width: 320 }).toJPEG(70).toString("base64")}`);
  } catch {
    // The page went away meanwhile.
  }
}
function trackTabPreview(contents, win, id) {
  contents.on("did-finish-load", () => setTimeout(() => { void captureTabPreview(win, id); }, 1200));
  contents.on("destroyed", () => tabPreviews.delete(id));
}

// Automatic picture-in-picture (as in Chrome and Arc): leaving a tab whose video is playing with
// sound pops the video out; coming back puts it back in the page.
const AUTO_PIP_ENTER = `(async () => {
  const video = [...document.querySelectorAll("video")].find(item => !item.paused && !item.ended && !item.muted && item.volume > 0
    && item.readyState >= 2 && item.clientWidth >= 200 && !item.disablePictureInPicture);
  if (!video || document.pictureInPictureElement) return false;
  try { await video.requestPictureInPicture(); video.dataset.foxAutoPip = "1"; return true; } catch { return false; }
})()`;
const AUTO_PIP_EXIT = `(async () => {
  const video = document.pictureInPictureElement;
  if (!video || video.dataset.foxAutoPip !== "1") return false;
  delete video.dataset.foxAutoPip;
  try { await document.exitPictureInPicture(); return true; } catch { return false; }
})()`;

function autoPictureInPicture(win) {
  const { activeTabId } = win.tabManager.getState();
  const previous = win.lastActiveTabId;
  win.lastActiveTabId = activeTabId;
  if (previous === activeTabId || cachedPageToolsSettings.prefs.autoPip === false) return;
  const contentsOf = id => win.tabManager.getTabViews().find(item => item.id === id)?.view?.webContents;
  const left = previous && contentsOf(previous);
  if (left && !left.isDestroyed() && /^https?:/u.test(left.getURL())) {
    void left.executeJavaScriptInIsolatedWorld(1002, [{ code: AUTO_PIP_ENTER }], true).catch(() => {});
  }
  const arrived = activeTabId && contentsOf(activeTabId);
  if (arrived && !arrived.isDestroyed() && /^https?:/u.test(arrived.getURL())) {
    void arrived.executeJavaScriptInIsolatedWorld(1002, [{ code: AUTO_PIP_EXIT }], true).catch(() => {});
  }
}

async function pictureInPicture(contents, x, y) {
  const point = Number.isFinite(x) && Number.isFinite(y) ? `document.elementFromPoint(${Math.round(x)}, ${Math.round(y)})` : "null";
  const code = `(async () => {
    const at = ${point};
    const videos = [...document.querySelectorAll("video")];
    const video = at?.closest?.("video") ?? videos.find(item => !item.paused) ?? videos.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
    if (!video) return "none";
    if (document.pictureInPictureElement === video) { await document.exitPictureInPicture(); return "exited"; }
    try { await video.requestPictureInPicture(); return "entered"; } catch { return "failed"; }
  })()`;
  let result = "failed";
  try {
    result = await contents.executeJavaScriptInIsolatedWorld(1002, [{ code }], true);
  } catch {
    result = "failed";
  }
  if (result === "none") toast("No video on this page");
  else if (result === "failed") toast("This video can't play in picture in picture");
}

/* Workspaces: named sets of tabs; each non-default workspace has its own logins. */
function workspacesOf(settings) {
  const list = Array.isArray(settings?.workspaces) ? settings.workspaces.filter(item =>
    item && /^[a-z0-9-]{1,40}$/u.test(item.id) && typeof item.name === "string") : [];
  return list.some(item => item.id === DEFAULT_WORKSPACE) ? list : [{ id: DEFAULT_WORKSPACE, name: "Personal" }, ...list];
}

function partitionFor(workspaceId) {
  if (!workspaceId || workspaceId === DEFAULT_WORKSPACE) return undefined;
  const partition = workspaceId === PRIVATE_WORKSPACE
    // No "persist:" prefix: cookies and site data live in memory only.
    ? PRIVATE_PARTITION
    : `persist:fox-ws-${workspaceId}`;
  const target = session.fromPartition(partition);
  sessionPartitions.set(target, partition);
  setupSession(target);
  return partition;
}
















/* Private browsing */
/* Windows: each browser window has its own tabs, split view, and panel. Shared code reaches
   "the" window through `fox`/`split` (the focused window) and `tabManager`, a router that sends
   calls about a tab or group to the window holding it and everything else to the focused one. */
const browserWindows = new Set();
let currentWindow = null;
let quitting = false;
const ownerOfTab = id => [...browserWindows].find(win => win.tabManager.getState().tabs.some(tab => tab.id === id)) ?? null;
const ownerOfGroup = id => [...browserWindows].find(win => win.tabManager.getGroup(id)) ?? null;
const ROUTE_BY_TAB = new Set(["activateTab", "navigate", "closeTab", "zoomTab", "sleepTab", "moveTab", "pinTab", "muteTab", "setAutoRefresh", "goBack", "goForward", "reload"]);
const ROUTE_BY_GROUP = new Set(["updateGroup", "moveGroup", "closeGroup", "getGroup"]);
const tabRouter = new Proxy({}, {
  get(_target, method) {
    if (method === "getTabIdForWebContents") {
      return contents => {
        for (const win of browserWindows) {
          const id = win.tabManager.getTabIdForWebContents(contents);
          if (id) return id;
        }
        return null;
      };
    }
    if (method === "getTabViews") return () => [...browserWindows].flatMap(win => win.tabManager.getTabViews());
    if (method === "allTabs") return () => [...browserWindows].flatMap(win => win.tabManager.getState().tabs.map(tab => ({ ...tab, windowId: win.id })));
    return (...args) => {
      let win = currentWindow;
      if (ROUTE_BY_TAB.has(method)) win = ownerOfTab(args[0]) ?? currentWindow;
      else if (ROUTE_BY_GROUP.has(method)) win = ownerOfGroup(args[0]) ?? currentWindow;
      else if ((method === "groupTabs" || method === "ungroupTabs") && args[0]?.length) win = ownerOfTab(args[0][0]) ?? currentWindow;
      if (!win) return method === "getState" ? { tabs: [], groups: [], activeTabId: null, activeWorkspace: DEFAULT_WORKSPACE } : undefined;
      return win.tabManager[method](...args);
    };
  }
});

// Tabs that reload themselves (the tab menu's "Auto-refresh every…"); off for every tab until chosen.
const autoRefresher = createAutoRefresher({
  check: id => {
    const tab = tabRouter.allTabs().find(item => item.id === id);
    if (!tab) return "gone";
    return /^https?:/u.test(tab.url ?? "") && !tab.sleeping && !tab.loading;
  },
  reload: id => tabRouter.reload(id),
  onChange: (id, seconds) => { tabRouter.setAutoRefresh(id, seconds); }
});

// Makes `win` the window that shared code acts on (its split view and panel come along).
function useWindow(win) {
  if (!win || win === currentWindow || win.closed) return;
  if (currentWindow) currentWindow.split = split;
  swapPanelWindow(currentWindow, win);
  currentWindow = win;
  fox = win.fox;
  split = win.split ?? null;
}

function windowForContents(contents) {
  if (!contents) return null;
  for (const win of browserWindows) {
    if (win.fox.uiView.webContents === contents || win.tabManager.getTabIdForWebContents(contents) || win.peek?.owns(contents) || win.toast?.owns(contents)) return win;
  }
  return null;
}

// Every IPC message first switches to the window it came from (from a page or the browser UI).
function routeIpcToSenderWindow() {
  const handle = ipcMain.handle.bind(ipcMain);
  const on = ipcMain.on.bind(ipcMain);
  ipcMain.handle = (channel, listener) => handle(channel, (event, ...args) => {
    useWindow(windowForContents(event.sender));
    return listener(event, ...args);
  });
  ipcMain.on = (channel, listener) => on(channel, (event, ...args) => {
    useWindow(windowForContents(event.sender));
    return listener(event, ...args);
  });
}

async function createBrowserWindow({ isPrivate = false, position = null } = {}) {
  const win = { id: randomUUID(), isPrivate, split: null, panel: null, closed: false, fox: null, tabManager: null };
  win.fox = createFoxWindow({
    electron: { BaseWindow, WebContentsView },
    uiPath: join(here, "ui", "index.html"),
    uiPreloadPath: join(here, "preload-ui.cjs"),
    iconPath: ICON_PATH,
    caption: captionColors({ dark: nativeTheme.shouldUseDarkColors, isPrivate }),
    dimmedCaption: dimmedCaptionColors({ dark: nativeTheme.shouldUseDarkColors, isPrivate }),
    onSplitLayout: bounds => {
      const winSplit = win === currentWindow ? split : win.split;
      if (winSplit && bounds) winSplit.ratio = bounds.ratio;
      const contents = win.fox?.uiView.webContents;
      if (contents && !contents.isDestroyed()) contents.send("fox:split-bounds", bounds);
    }
  });
  if (position) win.fox.window.setPosition(Math.round(position.x - 120), Math.round(position.y - 20));
  win.toast = createToastController({
    createView: options => new WebContentsView(options),
    foxWindow: win.fox,
    htmlPath: join(here, "ui", "toast.html"),
    preloadPath: join(here, "preload-toast.cjs"),
    onEvent: event => { if (!win.fox.uiView.webContents.isDestroyed()) win.fox.uiView.webContents.send("fox:toast:event", event); },
    focusPage: () => (win.peek?.state() ? win.peek.focus() : win.tabManager?.getActiveView()?.webContents.focus?.())
  });
  browserWindows.add(win);
  win.fox.window.on("focus", onBrowserWindowFocus);
  win.fox.window.on("blur", onBrowserWindowBlur);
  useWindow(win);
  const settings = await settingsStore.load();
  win.fox.setFramed?.(uiPrefs(settings).roundedFrame);
  win.fox.window.setBackgroundColor?.(windowBackground({ dark: nativeTheme.shouldUseDarkColors, isPrivate }));
  win.fox.uiView.webContents.on("did-finish-load", () => {
    void applyAccentTo(win.fox.uiView.webContents);
    // A browser UI loaded again after a crash starts without its command bar.
    win.fox.setCaptionDimmed(false);
  });
  // A crashed browser UI would leave a blank window with live tabs behind it: load it again and
  // send it the current state. Give up after repeated crashes so a broken UI can't loop forever.
  const uiCrashes = [];
  win.fox.uiView.webContents.on("render-process-gone", (_event, details) => {
    const ui = win.fox.uiView.webContents;
    console.error("[squelch] browser UI process gone:", details?.reason);
    if (details?.reason === "clean-exit" || win.closed || ui.isDestroyed()) return;
    const at = Date.now();
    uiCrashes.push(at);
    while (uiCrashes.length && at - uiCrashes[0] > 60_000) uiCrashes.shift();
    if (uiCrashes.length > 3) return;
    ui.once("did-finish-load", () => { void publishBrowserState(); });
    ui.reload();
  });
  win.tabManager = createTabManager({
    workspace: isPrivate ? PRIVATE_WORKSPACE : DEFAULT_WORKSPACE,
    createWebContentsView: options => new WebContentsView(options),
    newTabPage: newTabPageFor,
    localAddress: localFileAddress,
    // Either new tab page stands for no address, also the one no longer chosen (reached with Back).
    ownPage: url => isOwnPage(url) && !isNewTabPage(url),
    partitionFor,
    defaultZoom: () => defaultZoom,
    restoreSnapshot: (contents, snapshot) => {
      void contents.executeJavaScriptInIsolatedWorld(1003, [{ code: restoreSnapshotScript(snapshot) }]).catch(() => {});
    },
    attachPageView: view => {
      useWindow(win);
      attachForActive(view);
    },
    preloadPath: join(here, "preload-site.cjs"),
    onWindowOpen: windowOpenGate(win),
    onNavigating: id => {
      const contents = win.tabManager.getTabViews().find(item => item.id === id)?.view.webContents;
      if (contents) {
        mediaLog.clear(contents.id);
      }
    },
    onViewCreated: (id, view) => {
      wireTabView(view, win);
      trackTabPreview(view.webContents, win, id);
      extensionTabCreated(view.webContents, win, win.tabManager.getState().tabs.find(tab => tab.id === id)?.workspaceId);
    },
    onState: () => {
      const state = win.tabManager.getState();
      win.peek?.reconcile();
      const winSplit = win === currentWindow ? split : win.split;
      if (winSplit) {
        const ids = new Set(state.tabs.map(tab => tab.id));
        if (!ids.has(winSplit.left) || !ids.has(winSplit.right)) {
          useWindow(win);
          exitSplit();
        }
      }
      // A window whose last tab closed goes away, like Chrome.
      if (!state.tabs.length && !win.closed && browserWindows.has(win) && win.started) {
        // A save still waiting would find no tabs here. Keep the one that closed the only window.
        const last = win.tabManager.listClosedTabs()[0];
        if (last && restoreSessionPref && !win.isPrivate && sessionStore?.pending() && isOnlyNormalWindow(win)) {
          sessionStore.schedule({ tabs: [{ url: last.url, title: last.title }], activeIndex: 0 });
        }
        win.fox.window.close();
        return;
      }
      saveSession();
      releaseVisitedTabs(win);
      if (win === currentWindow) extensionActiveTabChanged(win);
      autoPictureInPicture(win);
      filmTabsChanged(win);
      void newTabPageUrl().then(url => { newTabUrl = url; });
      scheduleTabStatePush();
    }
  });
  win.escTap = createEscapeTap();
  win.shortcuts = createBrowserShortcutHandler({
    tabManager: win.tabManager,
    focusAddress: () => {
      win.fox.uiView.webContents.focus();
      win.fox.uiView.webContents.send("fox:focus-address");
    },
    closeWindow: () => win.fox.window.close(),
    command: (name, value) => {
      useWindow(win);
      void runCommand(name, value);
    }
  });
  win.fox.uiView.webContents.on("context-menu", (_event, params) => {
    useWindow(win);
    if (params.isEditable) showContextMenu(win.fox.uiView.webContents, params, { page: false });
  });
  win.fox.uiView.webContents.on("before-input-event", (event, input) => {
    useWindow(win);
    if (input.type === "keyDown" && input.key === "Escape" && win.peek?.state()) {
      event.preventDefault(); win.escTap.reset(); void win.peek.dismiss(); return;
    }
    if (filmEscapeFromUi(win, input)) { event.preventDefault(); win.escTap.reset(); return; }
    const handled = win.shortcuts(input);
    if (handled) event.preventDefault();
    watchForDoubleEscape(win, input, handled);
  });
  win.fox.window.on("focus", () => {
    useWindow(win);
    extensionActiveTabChanged(win);
    void publishBrowserState();
  });
  win.fox.window.on("close", () => {
    if (!quitting && !win.isPrivate) {
      rememberClosedWindow(win);
      // Squelch quits after the only window, when its tabs are gone, so write them now.
      if (isOnlyNormalWindow(win) && win.tabManager.getState().tabs.length) {
        saveSession();
        sessionStore.flush();
      }
    }
    if (!quitting) return;
    saveSession();
    sessionStore.flush();
  });
  win.fox.window.on("closed", () => {
    win.closed = true;
    win.peek?.close();
    win.toast.close();
    browserWindows.delete(win);
    // A closed BaseWindow leaves its views' pages running; close them too.
    for (const { view } of win.tabManager.getTabViews()) {
      if (!view.webContents.isDestroyed()) view.webContents.close?.();
    }
    if (!win.fox.uiView.webContents.isDestroyed()) win.fox.uiView.webContents.close();
    if (currentWindow === win) {
      currentWindow = null;
      const next = [...browserWindows].at(-1);
      if (next) useWindow(next);
    }
    // Closing a window (not quitting) drops its tabs from the saved session.
    if (!quitting) saveSession();
    void publishBrowserState();
  });
  return win;
}

// Moves a tab (with its back/forward history) to another window, or to a new one.
async function moveTabToWindow(tabId, target = null, { index = null, position = null } = {}) {
  const source = ownerOfTab(tabId);
  const tab = source?.tabManager.getState().tabs.find(item => item.id === tabId);
  if (!tab || target === source) return false;
  if (target && target.isPrivate !== source.isPrivate) {
    toast("Private and normal tabs can't be mixed");
    return false;
  }
  const view = source.tabManager.getTabViews().find(item => item.id === tabId)?.view;
  const history = view?.webContents.navigationHistory;
  const entries = (history?.getAllEntries?.() ?? []).filter(entry => /^https?:/u.test(entry.url));
  const activeIndex = Math.max(0, Math.min(history?.getActiveIndex?.() ?? entries.length - 1, entries.length - 1));
  if (!target) target = await createBrowserWindow({ isPrivate: source.isPrivate, position });
  useWindow(target);
  const newId = target.tabManager.createTab(tab.url || undefined, {
    workspaceId: target.tabManager.getActiveWorkspace(), title: tab.title, zoom: tab.zoom, pinned: tab.pinned,
    history: entries.length ? { entries, index: activeIndex } : null
  });
  target.started = true;
  if (Number.isInteger(index)) target.tabManager.moveTab(newId, index);
  source.tabManager.closeTab(tabId, { remember: false });
  target.fox.window.focus();
  return true;
}

async function newBrowserWindow() {
  const win = await createBrowserWindow();
  win.tabManager.createTab();
  win.started = true;
  return win;
}

const isPrivateTab = tabId => tabRouter.allTabs().find(tab => tab.id === tabId)?.workspaceId === PRIVATE_WORKSPACE;
// The session tells even when the tab isn't listed (being created, moved or closed).
const isPrivatePage = contents => contents.session === session.fromPartition(PRIVATE_PARTITION) || isPrivateTab(tabManager.getTabIdForWebContents(contents));
let privateWasOpen = false;

// Private browsing opens in its own window (one at a time), like Chrome's incognito window.
async function openPrivate(url) {
  let win = [...browserWindows].find(item => item.isPrivate);
  if (win) {
    useWindow(win);
    win.tabManager.createTab(url, { workspaceId: PRIVATE_WORKSPACE });
    win.fox.window.focus();
    return true;
  }
  win = await createBrowserWindow({ isPrivate: true });
  const id = win.tabManager.createTab(url, { workspaceId: PRIVATE_WORKSPACE });
  win.started = true;
  // A new private window is ready for typing, like a new tab (Ctrl+T).
  if (!url) {
    focusAddressBar(win);
    const contents = win.tabManager.getTabViews().find(item => item.id === id)?.view?.webContents;
    if (contents) holdAddressFocus(win, id, contents, { skipFirstNavigation: true });
  }
  return true;
}

function closePrivate() {
  for (const win of [...browserWindows].filter(item => item.isPrivate)) win.fox.window.close();
}

// When the last private tab closes, its cookies, storage, and cache are wiped, like closing an incognito window.
async function wipePrivateIfClosed() {
  const open = tabRouter.allTabs().some(tab => tab.workspaceId === PRIVATE_WORKSPACE);
  if (open || !privateWasOpen) {
    privateWasOpen = open;
    return;
  }
  privateWasOpen = false;
  closePanelsFor(PRIVATE_PARTITION);
  const target = session.fromPartition(PRIVATE_PARTITION);
  await target.clearStorageData().catch(() => {});
  await target.clearCache().catch(() => {});
  await target.clearAuthCache?.().catch(() => {});
  toast("Private browsing closed — its cookies, site data, and cache were deleted");
}

// change(list) gets the latest saved workspaces, so two edits made at once both stick.
async function saveWorkspaces(change) {
  await settingsStore.update("workspaces", workspaces => change(workspacesOf({ workspaces })));
  await publishBrowserState();
}

async function createWorkspace(name) {
  const clean = String(name ?? "").trim().slice(0, 40);
  if (!clean) return { ok: false };
  const id = `${clean.toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "").slice(0, 24) || "space"}-${randomUUID().slice(0, 6)}`;
  await saveWorkspaces(list => [...list, { id, name: clean }]);
  exitSplit();
  tabManager.switchWorkspace(id);
  toast(`Workspace “${clean}” — separate logins from your other workspaces`);
  return { ok: true, id };
}

async function renameWorkspace(id, name) {
  const clean = String(name ?? "").trim().slice(0, 40);
  const list = workspacesOf(await settingsStore.load());
  if (!clean || !list.some(item => item.id === id)) return { ok: false };
  await saveWorkspaces(current => current.map(item => (item.id === id ? { ...item, name: clean } : item)));
  return { ok: true };
}

async function deleteWorkspace(id) {
  const list = workspacesOf(await settingsStore.load());
  const target = list.find(item => item.id === id);
  if (!target || id === DEFAULT_WORKSPACE) return { ok: false };
  const choice = await dialog.showMessageBox(fox.window, {
    type: "warning", title: "Delete workspace", noLink: true, cancelId: 1, defaultId: 1,
    message: `Delete the workspace “${target.name}”?`,
    detail: "Its tabs close and its saved logins, cookies, and site data are erased.",
    buttons: ["Delete", "Cancel"]
  });
  if (choice.response !== 0) return { ok: false };
  exitSplit();
  if (tabManager.getActiveWorkspace() === id) tabManager.switchWorkspace(DEFAULT_WORKSPACE);
  for (const tab of tabManager.getState().tabs.filter(item => item.workspaceId === id)) tabManager.closeTab(tab.id);
  await session.fromPartition(`persist:fox-ws-${id}`).clearStorageData().catch(() => {});
  await saveWorkspaces(current => current.filter(item => item.id !== id));
  return { ok: true };
}

async function showWorkspaceMenu() {
  if (currentWindow?.isPrivate) {
    Menu.buildFromTemplate([
      { label: "New private tab", accelerator: "Ctrl+T", click: () => { void openPrivate(); } },
      { label: "Close private window", click: () => closePrivate() }
    ]).popup({ window: fox.window });
    return true;
  }
  const list = workspacesOf(await settingsStore.load());
  const current = tabManager.getActiveWorkspace();
  const active = list.find(item => item.id === current);
  Menu.buildFromTemplate([
    ...list.map((item, index) => ({
      label: item.name, type: "radio", checked: item.id === current,
      accelerator: index < 9 ? `Ctrl+Alt+${index + 1}` : undefined,
      click: () => { exitSplit(); tabManager.switchWorkspace(item.id); }
    })),
    { type: "separator" },
    { label: "New window", accelerator: "Ctrl+N", click: () => { void newBrowserWindow(); } },
    { label: "New private window", accelerator: "Ctrl+Shift+N", click: () => { void openPrivate(); } },
    { type: "separator" },
    { label: "New workspace…", click: () => fox.uiView.webContents.send("fox:command", "new-workspace") },
    { label: `Rename “${active?.name ?? "workspace"}”…`, click: () => fox.uiView.webContents.send("fox:command", "rename-workspace") },
    { label: `Delete “${active?.name ?? "workspace"}”…`, enabled: current !== DEFAULT_WORKSPACE, click: () => { void deleteWorkspace(current); } }
  ]).popup({ window: fox.window });
  return true;
}

async function moveTabToWorkspace(tabId, workspaceId) {
  const tab = tabManager.getState().tabs.find(item => item.id === tabId);
  if (!tab || tab.workspaceId === workspaceId) return false;
  // Workspaces use separate browsing sessions, so the page reopens in the target workspace.
  const reopened = tab.url ? tabManager.createTab(tab.url, { workspaceId, background: true, lazy: true, title: tab.title, zoom: tab.zoom }) : null;
  if (split && (split.left === tabId || split.right === tabId)) exitSplit();
  tabManager.closeTab(tabId);
  const name = workspacesOf(await settingsStore.load()).find(item => item.id === workspaceId)?.name ?? "workspace";
  toast(reopened ? `Moved to “${name}”` : "Nothing to move");
  return Boolean(reopened);
}

/* Split view: two tabs of one workspace side by side. */
function attachForActive(view) {
  const views = tabManager ? tabManager.getTabViews() : [];
  const id = views.find(item => item.view === view)?.id;
  if (split && id && (split.left === id || split.right === id)) {
    const left = views.find(item => item.id === split.left)?.view;
    const right = views.find(item => item.id === split.right)?.view;
    if (left && right) return fox.attachPageViews([left, right]);
  }
  if (split) split = null;
  fox.attachPageView(view);
}

function startSplit(otherId) {
  const { activeTabId, tabs } = tabManager.getState();
  const active = tabs.find(item => item.id === activeTabId);
  const other = tabs.find(item => item.id === otherId);
  if (!active || !other || active.id === other.id || active.workspaceId !== other.workspaceId) return false;
  // A sleeping or restored tab has no page yet; both sides of a split need one.
  tabManager.wakeTab(other.id);
  split = { left: active.id, right: other.id, ratio: 0.5 };
  fox.setSplitRatio(0.5);
  tabManager.activateTab(active.id);
  toast("Split view — click a side to use it");
  return true;
}

function exitSplit() {
  if (!split) return false;
  split = null;
  const view = tabManager.getActiveView();
  fox.attachPageView(view);
  void publishBrowserState();
  return true;
}

/* Built-in tools: element hiding, cookie banners, YouTube, SponsorBlock (see site-tools.mjs). */
let forceDarkActive = false;
const sponsorCache = new Map();

function sponsorCategoriesOf(settings) {
  const saved = Array.isArray(settings?.sponsorCategories) ? settings.sponsorCategories.filter(name => Object.hasOwn(SPONSOR_CATEGORIES, name)) : null;
  return saved ?? [...DEFAULT_SPONSOR_CATEGORIES];
}

// Styles are attached to each new document, so they're added on every page load.
const pageStyles = createPageStyles({ sheetsFor: pageSheets });
async function pageSheets(url) {
  const host = new URL(url).hostname;
  const settings = await settingsStore.load();
  const prefs = uiPrefs(settings);
  const sheets = {};
  if (prefs.contentBlocking && contentBlocker && !(settings.blockerAllowlist ?? []).includes(siteOf(host))) sheets.filters = contentBlocker.cosmeticCss(host, url);
  if (prefs.cookieBanners && cookieBlocker && !(settings.blockerAllowlist ?? []).includes(siteOf(host))) sheets.cookies = cookieBlocker.cosmeticCss(host);
  if (prefs.overlayBlocker && annoyanceBlocker && !(settings.blockerAllowlist ?? []).includes(siteOf(host)) && !(settings.popupAllowlist ?? []).includes(siteOf(host))) sheets.annoyances = annoyanceBlocker.cosmeticCss(host);
  if (prefs.youtubeHideShorts && isYouTube(url)) sheets.shorts = HIDE_SHORTS_CSS;
  return sheets;
}

async function runPageScripts(contents) {
  if (contents.isDestroyed()) return;
  const url = contents.getURL();
  if (!/^https?:/u.test(url)) return;
  const settings = await settingsStore.load();
  const prefs = uiPrefs(settings);
  if (prefs.cookieBanners && prefs.cookieReject && !(settings.blockerAllowlist ?? []).includes(siteOf(new URL(url).hostname))) {
    const documentId = shieldPage(contents.id).document;
    // Consent banners often appear a moment after load, so try a few times.
    for (const delay of [0, 1500, 4000]) {
      setTimeout(() => {
        if (contents.isDestroyed() || shieldPage(contents.id).document !== documentId) return;
        void contents.executeJavaScript(REJECT_COOKIES_SCRIPT).then(result => {
          if (contents.isDestroyed() || shieldPage(contents.id).document !== documentId) return;
          for (let index = 0; index < (result?.closed ?? 0); index++) recordShieldEvent(contents.id, "cookies", null, contents.session === session.fromPartition(PRIVATE_PARTITION));
          if (result?.closed) scheduleStatePublish();
        }).catch(() => {});
      }, delay);
    }
  }
  if (isYouTube(url)) {
    const speed = YOUTUBE_SPEEDS.includes(settings.youtubeSpeed) ? settings.youtubeSpeed : 1;
    const quality = youtubeQualityOf(settings);
    if (quality !== "auto" || speed !== 1) {
      void contents.executeJavaScript(youtubePlayerScript({ quality, speed })).catch(() => {});
    }
    await applySponsorBlock(contents, url, settings);
  }
}

async function applySponsorBlock(contents, url, settings) {
  const prefs = uiPrefs(settings);
  const videoId = youtubeVideoId(url);
  if (!prefs.sponsorBlock || !videoId || contents.isDestroyed()) return;
  const categories = sponsorCategoriesOf(settings);
  const key = `${videoId}|${categories.join(",")}`;
  let segments = sponsorCache.get(key)?.segments;
  if (!segments) {
    segments = [];
    try {
      // Only the first 4 characters of the video ID's SHA-256 leave this computer.
      const prefix = createHash("sha256").update(videoId).digest("hex").slice(0, 4);
      const response = await net.fetch(sponsorLookupUrl(prefix, categories), { headers: { Accept: "application/json" } });
      if (response.ok) segments = pickSegments(await response.json(), videoId, categories);
    } catch {
      segments = [];
    }
    sponsorCache.set(key, { segments, at: Date.now() });
    setTimeout(() => sponsorCache.delete(key), 30 * 60_000);
  }
  if (!contents.isDestroyed() && youtubeVideoId(contents.getURL()) === videoId) {
    void contents.executeJavaScriptInIsolatedWorld(1006, [{ code: sponsorSkipScript(videoId, segments) }]).catch(() => {});
  }
}

/* YouTube extras (preload-youtube.cjs): dislike counts and the speed remembered per channel. */
const dislikeCache = new Map();
const DISLIKE_CACHE_MAX = 300;
const DISLIKE_TTL = 30 * 60_000;

async function dislikeText(videoId) {
  const cached = dislikeCache.get(videoId);
  if (cached && Date.now() - cached.at < DISLIKE_TTL) return cached.text;
  let text = "";
  try {
    // No cookies are sent; only the video ID leaves this computer. FOX_RYD_API points tests at a stand-in.
    const response = await net.fetch(dislikeUrl(videoId, process.env.FOX_RYD_API || undefined), { headers: { Accept: "application/json" }, credentials: "omit", signal: AbortSignal.timeout(8000) });
    if (response.ok) text = parseDislikeResponse(await response.json())?.text ?? "";
  } catch {
    text = "";
  }
  if (!text && cached) return cached.text;
  dislikeCache.delete(videoId);
  dislikeCache.set(videoId, { text, at: Date.now() });
  while (dislikeCache.size > DISLIKE_CACHE_MAX) dislikeCache.delete(dislikeCache.keys().next().value);
  return text;
}

function registerYouTubeIpc() {
  const fromYouTubeTab = event => {
    try {
      return Boolean(tabManager.getTabIdForWebContents(event.sender)) && isYouTubeHost(new URL(event.senderFrame?.url ?? event.sender.getURL()).hostname);
    } catch {
      return false;
    }
  };
  ipcMain.handle("fox:youtube:config", async event => {
    if (!fromYouTubeTab(event)) return null;
    const settings = await settingsStore.load();
    return youtubeToolsConfig({ prefs: uiPrefs(settings), channelSpeeds: settings.youtubeChannelSpeeds, defaultSpeed: YOUTUBE_SPEEDS.includes(settings.youtubeSpeed) ? settings.youtubeSpeed : 1 });
  });
  // The page script already skips the lookup when the dislike count is off; this keeps the same
  // promise in the main process, where the request is actually made.
  ipcMain.handle("fox:youtube:dislikes", async (event, videoId) => {
    if (!fromYouTubeTab(event) || !validVideoId(videoId) || !uiPrefs(await settingsStore.load()).youtubeDislikes) return null;
    return { text: await dislikeText(videoId) };
  });
  ipcMain.on("fox:youtube:channel-speed", (event, input) => {
    const speed = cleanSpeed(input?.speed);
    if (!fromYouTubeTab(event) || !validChannel(input?.channel) || speed === null) return;
    void settingsStore.update("youtubeChannelSpeeds", speeds => setChannelSpeed(speeds, input.channel, speed));
  });
}

/* "QR code for this page": a small window with a code made on this computer, to scan with a phone. */
const qrPages = new Map();
let qrWindow = null;
function showQrWindow(url) {
  const address = String(url ?? "");
  if (!/^https?:\/\//u.test(address)) { toast("Only web pages can have a QR code"); return false; }
  const token = randomUUID();
  const code = encodeQr(address);
  qrPages.set(token, { url: address, svg: code ? qrSvg(code, { margin: 2 }) : "", version: code?.version ?? 0 });
  setTimeout(() => qrPages.delete(token), 30 * 60_000);
  if (qrWindow && !qrWindow.isDestroyed()) qrWindow.close();
  qrWindow = new BrowserWindow({
    width: 380, height: 540, minWidth: 320, minHeight: 440, parent: fox?.window, title: `${APP_NAME} QR code`, icon: ICON_PATH, autoHideMenuBar: true,
    minimizable: false, backgroundColor: pageBackground(nativeTheme.shouldUseDarkColors),
    webPreferences: { preload: join(here, "preload-site.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true }
  });
  qrWindow.setMenuBarVisibility(false);
  qrWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  qrWindow.webContents.on("will-navigate", event => event.preventDefault());
  qrWindow.on("closed", () => { qrWindow = null; });
  void qrWindow.loadFile(join(here, "ui", "qr.html"), { hash: token });
  return true;
}

/* A page the server says is missing (404, 410) gets a bar offering the Wayback Machine's copy. */
const ARCHIVE_BAR = (target, label) => `(() => {
  if (document.getElementById("fox-archive-offer")) return false;
  const host = document.createElement("div");
  host.id = "fox-archive-offer";
  host.style.cssText = "all: initial; position: fixed; top: 0; left: 0; right: 0; z-index: 2147483647;";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = '<style>.bar { display: flex; gap: 12px; align-items: center; padding: 8px 14px; background: #f5f9f5; color: #0b1d1f; border-bottom: 1px solid #4f6f6a; font: 14px system-ui, sans-serif; } .bar span { flex: 1; } a.go, button { font: inherit; padding: 4px 12px; border-radius: 2px; border: 1px solid #0b1d1f; color: #071011; background: #fed504; text-decoration: none; cursor: pointer; } button { color: inherit; background: transparent; border-color: #4f6f6a; } @media (prefers-color-scheme: dark) { .bar { background: #1d3b3d; color: #f3f4e9; border-color: #7f9f9a; } button { border-color: #7f9f9a; } }</style><div class="bar" role="region" aria-label="Archived copy"><span></span><a class="go"></a><button type="button">Dismiss</button></div>';
  root.querySelector("span").textContent = "This page wasn't found (error " + ${label} + ").";
  const link = root.querySelector("a.go");
  link.href = ${JSON.stringify(target)};
  link.textContent = "Open an archived copy";
  root.querySelector("button").addEventListener("click", () => host.remove());
  (document.documentElement).append(host);
  return true;
})()`;
const archiveOffered = new Map();
function offerArchivedCopy(contents, url) {
  const target = waybackUrl(url);
  if (!target || contents.isDestroyed()) return;
  const inject = () => {
    if (contents.isDestroyed() || contents.getURL() !== url) return;
    void contents.executeJavaScript(ARCHIVE_BAR(target, "404")).catch(() => {});
  };
  if (contents.isLoading()) contents.once("did-finish-load", inject);
  else inject();
}

/* Error pages: a friendly page instead of a blank tab when a load fails. */
const ERROR_PAGE = () => pathToFileURL(join(here, "ui", "error.html")).href;
const QR_PAGE = () => pathToFileURL(join(here, "ui", "qr.html")).href;
const errorPages = new Map();
const certificateFailures = new Map();

function showErrorPage(contents, code, url) {
  if (contents.isDestroyed()) return;
  const settled = settledUpgrades.get(contents.id);
  if (settled?.url === url && Date.now() - settled.at < 120_000) return;
  const upgrade = httpsUpgrades.get(contents.id);
  const upgradeFailed = upgrade?.https === url;
  let upgradeHost = "";
  try { upgradeHost = new URL(url).hostname; } catch { /* not a URL */ }
  const info = upgradeFailed && code !== -3 && !OFFLINE_CODES.has(code) ? httpsOnlyError(upgradeHost) : classifyLoadError(code, url);
  const token = randomUUID();
  let host = "";
  try { host = new URL(url).host; } catch { /* not a URL */ }
  const certificate = certificateFailures.get(`${contents.id}|${url}`) ?? null;
  const dnsTerm = info.kind === "dns" ? host.replace(/^www\./u, "") : "";
  errorPages.set(token, {
    ...info, url, host, contentsId: contents.id,
    certificate: certificate ? { subject: certificate.subject, issuer: certificate.issuer } : null,
    fingerprint: certificate?.fingerprint ?? null,
    canBypass: info.canBypass && (info.kind === "https-only" || Boolean(certificate?.fingerprint)),
    httpUrl: info.kind === "https-only" ? upgrade.http : null,
    searchTerm: dnsTerm,
    searchUrl: dnsTerm ? fillTemplate(searchSettings.engine.url, dnsTerm) : "",
    searchName: searchSettings.engine.name,
    archiveUrl: cachedPageToolsSettings.prefs.waybackOffer !== false && ARCHIVE_ERROR_KINDS.includes(info.kind) ? (waybackUrl(url) ?? "") : ""
  });
  if (info.kind === "https-only") settledUpgrades.set(contents.id, { url, at: Date.now() });
  setTimeout(() => errorPages.delete(token), 30 * 60_000);
  // The failed navigation leaves an empty entry behind; drop it so Back skips it.
  contents.once("did-navigate", () => {
    const history = contents.navigationHistory;
    const index = history?.getActiveIndex?.() ?? 0;
    if (index > 0 && history.getEntryAtIndex(index - 1)?.url === url) history.removeEntryAtIndex(index - 1);
  });
  void contents.loadURL(`${ERROR_PAGE()}#${token}`).catch(() => {});
}

async function acceptCertificateRisk(token) {
  const info = errorPages.get(token);
  if (info?.kind === "https-only" && info.httpUrl) {
    const site = siteOf(new URL(info.httpUrl).hostname);
    ({ httpExceptions } = await settingsStore.update("httpExceptions", saved => [...new Set([...(saved ?? []), site])].slice(-500)));
    errorPages.delete(token);
    const contents = tabManager.getTabViews().map(item => item.view.webContents).find(item => item.id === info.contentsId);
    if (contents && !contents.isDestroyed()) void contents.loadURL(info.httpUrl).catch(() => {});
    return true;
  }
  if (!info?.canBypass || !info.fingerprint) return false;
  await settingsStore.update("certExceptions", saved => [
    ...(saved ?? []).filter(item => item.host !== info.host),
    { host: info.host, fingerprint: info.fingerprint, addedAt: new Date().toISOString() }
  ]);
  errorPages.delete(token);
  const contents = tabManager.getTabViews().map(item => item.view.webContents).find(item => item.id === info.contentsId);
  if (contents && !contents.isDestroyed()) void contents.loadURL(info.url).catch(() => {});
  return true;
}

/* Memory saver: idle background tabs sleep to free memory (see memory-saver.mjs). */
async function sleepIdleTabs() {
  const settings = await settingsStore.load();
  if (!uiPrefs(settings).memorySaver) return;
  // Every window, not just the focused one: each keeps its own on-screen tab and split.
  const windows = [...browserWindows].filter(win => !win.closed && win.tabManager).map(win => ({
    id: win.id, tabs: win.tabManager.getState().tabs, activeTabId: win.tabManager.getState().activeTabId, split: splitOfWindow(win)
  }));
  const views = new Map(tabRouter.getTabViews().map(item => [item.id, item.view]));
  const picks = pickTabsToSleepInWindows({
    windows, now: Date.now(), minutes: settings.memorySaverMinutes,
    neverSleep: settings.neverSleepSites ?? [],
    isAudible: id => Boolean(views.get(id)?.webContents.isCurrentlyAudible?.())
  });
  for (const { tabId } of picks) await sleepWithSnapshot(tabId, views.get(tabId));
}

// A window's split: the live one for the focused window (the others keep theirs on the window).
const splitOfWindow = win => (win === currentWindow ? split : win.split ?? null);

// Saves scroll position and typed text first, so the tab comes back exactly as it was. A tab with
// unfinished typing or a picture-in-picture video stays awake instead (see shouldStayAwake).
async function sleepWithSnapshot(id, view) {
  if (shouldStayAwake(await captureArchiveSafety(id, view?.webContents))) return false;
  let snapshot = null;
  try {
    snapshot = await view?.webContents.executeJavaScriptInIsolatedWorld(1003, [{ code: CAPTURE_SNAPSHOT }]);
  } catch {
    snapshot = null;
  }
  // The snapshot took a moment: re-check against the window that holds the tab, not the focused one.
  if (ownerOfTab(id)?.tabManager.getState().activeTabId === id) return false;
  return tabManager.sleepTab(id, { snapshot: isSnapshot(snapshot) ? snapshot : null });
}

async function sleepTabsNow(ids) {
  const views = new Map(tabManager.getTabViews().map(item => [item.id, item.view]));
  let count = 0;
  for (const id of ids) {
    if (views.get(id)?.webContents.isCurrentlyAudible?.()) continue;
    const tabSplit = ownerOfTab(id) ? splitOfWindow(ownerOfTab(id)) : split;
    if (tabSplit && (tabSplit.left === id || tabSplit.right === id)) continue;
    if (await sleepWithSnapshot(id, views.get(id))) count++;
  }
  toast(count ? `${count} ${count === 1 ? "tab is" : "tabs are"} sleeping to save memory` : "No tabs could sleep");
}

async function toggleNeverSleep(url) {
  const site = siteFor(url);
  if (!site) return;
  let keep = false;
  await settingsStore.update("neverSleepSites", saved => {
    const list = new Set(saved ?? []);
    keep = !list.has(site);
    if (keep) list.add(site);
    else list.delete(site);
    return [...list].sort();
  });
  toast(keep ? `${site} will stay awake` : `${site} can sleep again`);
}

/* Download manager (IDM-style): settings, window, schedule, and after-completion actions. */
const SPEED_LIMITS = Object.freeze([0, 256, 512, 1024, 2048, 5120, 10240]);
const AFTER_ACTIONS = Object.freeze(["nothing", "close", "sleep", "shutdown"]);
let cachedDownloadSettings = null;
let afterAllAction = "nothing";
let lastClipboard = "";
let scheduleFiredOn = "";

function normalizeDownloadSettings(saved = {}) {
  const clamp = (value, low, high, fallback) => (Number.isInteger(value) && value >= low && value <= high ? value : fallback);
  const time = /^([01]\d|2[0-3]):[0-5]\d$/u.test(saved.scheduleTime ?? "") ? saved.scheduleTime : "02:00";
  return {
    connections: clamp(saved.connections, 1, 16, 8),
    maxConcurrent: clamp(saved.maxConcurrent, 1, 8, 3),
    speedLimitKb: SPEED_LIMITS.includes(saved.speedLimitKb) ? saved.speedLimitKb : 0,
    speedLimit: (SPEED_LIMITS.includes(saved.speedLimitKb) ? saved.speedLimitKb : 0) * 1024,
    sortByType: saved.sortByType === true,
    siteFolders: Array.isArray(saved.siteFolders) ? saved.siteFolders.filter(rule => typeof rule?.site === "string" && typeof rule?.folder === "string").slice(0, 50) : [],
    takeOverBrowserDownloads: saved.takeOverBrowserDownloads !== false,
    clipboard: saved.clipboard === true,
    scheduleEnabled: saved.scheduleEnabled === true,
    scheduleTime: time
  };
}

function downloadSettings() {
  return cachedDownloadSettings ?? normalizeDownloadSettings();
}

async function saveDownloadSettings(changes) {
  let next;
  await settingsStore.update("downloads", saved => {
    next = normalizeDownloadSettings({ ...(saved ?? {}), ...changes });
    return Object.fromEntries(Object.entries(next).filter(([key]) => key !== "speedLimit"));
  });
  cachedDownloadSettings = next;
  downloadManager.configure(next);
  publishDownloads();
  return next;
}

function openDownloadsWindow(batch = null) {
  if (!downloadsWindow || downloadsWindow.isDestroyed()) {
    downloadsWindow = new BrowserWindow({
      width: 1080, height: 720, minWidth: 820, minHeight: 480, title: `${APP_NAME} Downloads`, icon: ICON_PATH, backgroundColor: pageBackground(nativeTheme.shouldUseDarkColors),
      webPreferences: { preload: join(here, "preload-ui.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    downloadsWindow.setMenuBarVisibility(false);
    downloadsWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    downloadsWindow.webContents.on("will-navigate", event => event.preventDefault());
    downloadsWindow.on("closed", () => { downloadsWindow = null; });
    void downloadsWindow.loadFile(join(here, "ui", "downloads.html"));
  }
  downloadsWindow.show();
  if (batch) {
    const send = () => downloadsWindow?.webContents.send("fox:downloads:batch", batch);
    if (downloadsWindow.webContents.isLoading()) downloadsWindow.webContents.once("did-finish-load", send);
    else send();
  }
  return true;
}



















const OFFLINE_CODES = new Set([-106, -21]);

/* Privacy switches: HTTPS-only, Global Privacy Control, encrypted DNS */
async function applyPrivacySettings() {
  const settings = await settingsStore.load();
  const prefs = uiPrefs(settings);
  httpsOnlyOn = prefs.httpsOnly;
  httpExceptions = settings.httpExceptions ?? [];
  const gpcChanged = gpcOn !== prefs.gpc;
  gpcOn = prefs.gpc;
  if (gpcChanged) {
    for (const target of browsingSessions()) {
      if (gpcOn) target.registerPreloadScript?.({ type: "frame", id: "fox-gpc", filePath: join(here, "preload-gpc.cjs") });
      else target.unregisterPreloadScript?.("fox-gpc");
    }
  }
  try {
    app.configureHostResolver(hostResolverConfig(secureDnsPrefs(settings)));
  } catch (error) {
    toast(`Secure DNS couldn't be set: ${error.message}`);
  }
}











































async function collectLinks(tabId) {
  const view = tabManager.getTabViews().find(item => item.id === tabId)?.view;
  if (!view || !/^https?:/u.test(view.webContents.getURL())) {
    toast("Open a web page first");
    return false;
  }
  let links = [];
  try {
    links = await view.webContents.executeJavaScriptInIsolatedWorld(1007, [{ code: COLLECT_LINKS_SCRIPT }]);
  } catch {
    links = [];
  }
  const workspaceId = tabManager.getState().tabs.find(tab => tab.id === tabId)?.workspaceId;
  return openDownloadsWindow({
    pageTitle: view.webContents.getTitle(), pageUrl: view.webContents.getURL(), partition: partitionFor(workspaceId) ?? null,
    links: describeLinks(Array.isArray(links) ? links : [])
  });
}

function downloadMedia(tabId, url) {
  const view = tabManager.getTabViews().find(item => item.id === tabId)?.view;
  const media = view && mediaLog.list(view.webContents.id).find(item => item.url === url);
  if (!media) return null;
  const workspaceId = tabManager.getState().tabs.find(tab => tab.id === tabId)?.workspaceId;
  const title = safeFileName(view.webContents.getTitle() || "video");
  const added = downloadManager.add({
    url, kind: media.kind === "hls" ? "hls" : "fox", referrer: media.referrer || view.webContents.getURL(), partition: partitionFor(workspaceId) ?? null,
    fileName: media.kind === "hls" ? title : nameFromUrl(url, "", media.mime), via: media.via ?? null
  });
  if (added) toast(`Downloading ${added.fileName}`);
  return added;
}

// Runs once when the whole queue is done, then resets (like IDM's per-session option).
async function afterDownloadsFinish() {
  const action = afterAllAction;
  afterAllAction = "nothing";
  publishDownloads();
  if (action === "close") app.quit();
  else if (action === "sleep") execFile("rundll32.exe", ["powrprof.dll,SetSuspendState", "0,1,0"], () => {});
  else if (action === "shutdown") {
    execFile("shutdown.exe", ["/s", "/t", "60", "/c", "Squelch Browser finished your downloads. Windows will shut down in 60 seconds."], () => {});
    const choice = await dialog.showMessageBox({
      type: "warning", title: "Shutting down", noLink: true, defaultId: 0, cancelId: 0,
      message: "Downloads finished. Windows will shut down in 60 seconds.", buttons: ["Cancel shutdown", "Shut down now"]
    });
    if (choice.response === 0) execFile("shutdown.exe", ["/a"], () => {});
    else execFile("shutdown.exe", ["/s", "/t", "0"], () => {});
  }
}

function checkSchedule() {
  const settings = downloadSettings();
  if (!settings.scheduleEnabled) return;
  const now = new Date();
  const today = now.toDateString();
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  if (time === settings.scheduleTime && scheduleFiredOn !== today) {
    scheduleFiredOn = today;
    downloadManager.startQueue();
    toast("Scheduled downloads started");
  }
}

// Clipboard catch: offer copied file links (opt-in).
const clipboardPoll = createSwitchedInterval(() => { void checkClipboard(); }, 1500);
const anyBrowserWindowFocused = () => [...browserWindows].some(win => !win.fox.window.isDestroyed() && win.fox.window.isFocused());
function onBrowserWindowFocus() { void checkClipboard(); clipboardPoll.start(); }
function onBrowserWindowBlur() { setImmediate(() => { if (!anyBrowserWindowFocused()) clipboardPoll.stop(); }); }
async function checkClipboard() {
  if (!downloadSettings().clipboard) return;
  const text = await clipboard.readText().catch(() => "");
  if (text === lastClipboard) return;
  lastClipboard = text;
  const url = clipboardDownloadUrl(text);
  if (url && fox && !fox.uiView.webContents.isDestroyed()) fox.uiView.webContents.send("fox:clipboard-offer", { url, name: nameFromUrl(url) });
}

let downloadsTimer = null;
function publishDownloads() {
  // Progress events are frequent; coalesce them into at most ~6 UI updates per second.
  if (downloadsTimer) return;
  downloadsTimer = setTimeout(() => {
    downloadsTimer = null;
    const list = downloadManager.list();
    if (fox && !fox.uiView.webContents.isDestroyed()) fox.uiView.webContents.send("fox:downloads", list);
    if (downloadsWindow && !downloadsWindow.isDestroyed()) {
      downloadsWindow.webContents.send("fox:downloads:state", { list, settings: downloadSettings(), afterAll: afterAllAction });
    }
  }, 150);
}

async function openDownload(id) {
  const path = downloadManager.savePathFor(id);
  if (!path) return { ok: false, error: "The download has not finished." };
  const item = downloadManager.list().find(entry => entry.id === id);
  if (item?.risky) {
    const choice = await dialog.showMessageBox(fox.window, {
      type: "warning", title: "Open downloaded program?", noLink: true, cancelId: 1, defaultId: 1,
      message: `“${item.fileName}” can run programs on your computer.`,
      detail: `Only open it if you trust where it came from:\n${item.url}`,
      buttons: ["Open anyway", "Cancel"]
    });
    if (choice.response !== 0) return { ok: false };
  }
  const error = await shell.openPath(path);
  return error ? { ok: false, error } : { ok: true };
}

let cachedWorkspaces = [{ id: DEFAULT_WORKSPACE, name: "Personal" }];
let cachedNeverSleep = [];
let cachedCertExceptions = [];










function showTabMenu(id) {
  const { tabs } = tabManager.getState();
  const index = tabs.findIndex(tab => tab.id === id);
  const tab = tabs[index];
  if (!tab) return false;
  const closeMany = ids => { for (const other of ids) tabManager.closeTab(other); };
  const { activeTabId } = tabManager.getState();
  const inSplit = split && (split.left === id || split.right === id);
  const workspaces = cachedWorkspaces.filter(item => item.id !== tab.workspaceId);
  Menu.buildFromTemplate([
    inSplit
      ? { label: "Exit split view", click: () => exitSplit() }
      : { label: "Open in split view", enabled: id !== activeTabId, click: () => startSplit(id) },
    ...(workspaces.length ? [{ label: "Move to workspace", submenu: workspaces.map(item => ({ label: item.name, click: () => { void moveTabToWorkspace(id, item.id); } })) }] : []),
    ...groupTabMenuItems(tab),
    ...(/^https?:/u.test(tab.url ?? "") ? [{ label: "Add to reading list", click: () => { void addToReadingList(tab.url, tab.title); } }] : []),
    { label: "Move to new window", enabled: tabs.length > 1, click: () => { void moveTabToWindow(id); } },
    ...((others => (others.length ? [{
      label: "Move to window",
      submenu: others.map(win => ({ label: (win.tabManager.getState().tabs.find(item => item.id === win.tabManager.getState().activeTabId)?.title || "Window").slice(0, 60).replaceAll("&", "&&"), click: () => { void moveTabToWindow(id, win); } }))
    }] : []))([...browserWindows].filter(win => win !== currentWindow && win.isPrivate === currentWindow?.isPrivate))),
    { type: "separator" },
    { label: "New tab to the right", click: () => { tabManager.createTab(undefined, { openerId: id }); } },
    { type: "separator" },
    { label: "Reload", enabled: Boolean(tab.url), click: () => tabManager.reload(id) },
    { label: "Duplicate", enabled: Boolean(tab.url), click: () => tabManager.createTab(tab.url, { openerId: id }) },
    { label: tab.pinned ? "Unpin" : "Pin", click: () => tabManager.pinTab(id, !tab.pinned) },
    { label: tab.muted ? "Unmute tab" : "Mute tab", accelerator: "CmdOrCtrl+M", click: () => toggleMute(id) },
    ...(siteFor(tab.url) ? [{
      label: `${cachedMutedSites.includes(siteFor(tab.url)) ? "Unmute" : "Mute"} ${siteFor(tab.url)}`,
      click: () => { void toggleSiteMute(id); }
    }] : []),
    { label: "Copy link", enabled: Boolean(tab.url), click: () => clipboard.writeText(tab.url) },
    ...(cachedPageToolsSettings.prefs.autoRefreshMenu !== false ? [{
      label: "Auto-refresh every…",
      enabled: /^https?:/u.test(tab.url ?? ""),
      submenu: [...AUTO_REFRESH_CHOICES, 0].map(seconds => ({
        label: refreshLabel(seconds), type: "radio", checked: (autoRefresher.seconds(id)) === seconds,
        click: () => { autoRefresher.start(id, seconds); }
      }))
    }] : []),
    { label: "Add to side panel", enabled: /^https?:/u.test(tab.url ?? ""), click: () => { void addPanel(tab.url, tab.title).catch(error => toast(error.message)); } },
    { type: "separator" },
    { label: "Sleep this tab", enabled: id !== activeTabId && Boolean(tab.url) && !tab.sleeping, click: () => { void sleepTabsNow([id]); } },
    { label: "Sleep other tabs", enabled: tabs.length > 1, click: () => void sleepTabsNow(tabs.filter(other => other.id !== activeTabId && other.workspaceId === tab.workspaceId && !other.pinned).map(other => other.id)) },
    ...(siteFor(tab.url) ? [{
      label: cachedNeverSleep.includes(siteFor(tab.url)) ? `Let ${siteFor(tab.url)} sleep` : `Keep ${siteFor(tab.url)} awake`,
      click: () => { void toggleNeverSleep(tab.url); }
    }] : []),
    { type: "separator" },
    { label: "Close", accelerator: "CmdOrCtrl+W", click: () => (tabs.length === 1 ? fox.window.close() : tabManager.closeTab(id)) },
    { label: "Close other tabs", enabled: tabs.length > 1, click: () => closeMany(tabs.filter(other => other.id !== id && !other.pinned).map(other => other.id)) },
    { label: "Close tabs to the right", enabled: index < tabs.length - 1, click: () => closeMany(tabs.slice(index + 1).filter(other => !other.pinned).map(other => other.id)) }
  ]).popup({ window: fox.window });
  return true;
}

// A new tab is ready for typing right away: the address bar gets the keyboard, and keeps it once
// the new-tab page has loaded (loading pages otherwise take focus).
function focusAddressBar(win = currentWindow) {
  if (!win || win.fox.uiView.webContents.isDestroyed()) return;
  const ui = win.fox.uiView.webContents;
  // At launch the browser's own page may still be loading, and a message sent before it listens
  // is lost: the address bar gets the keyboard once that page is ready.
  if (ui.isLoading()) {
    ui.once("did-finish-load", () => focusAddressBar(win));
    return;
  }
  ui.focus();
  ui.send("fox:focus-address");
}

// Electron gives a newly attached page the keyboard a moment after it is shown, which would swallow
// keys typed right after Ctrl+T or right after launch. Until the person clicks into the page, goes
// somewhere else, or a few seconds after it has loaded, focus the page takes by itself goes back to
// the address bar. `skipFirstNavigation`: the page's own first load (a new tab) doesn't count.
const OWN_PAGE_NAME = null;
const NEW_TAB_PAGE = () => pathToFileURL(join(here, "ui", "newtab.html")).href;
// Squelch's own start page. An edition that brings another page (NEW_TAB_PAGE) opens that one only once it
// is chosen in Settings; elsewhere the two are the same.
const START_PAGE = () => pathToFileURL(join(here, "ui", "newtab.html")).href;
const ownNewTabPage = () => (NEW_TAB_PAGE() === START_PAGE() ? null : NEW_TAB_PAGE());
const currentNewTabPage = () => (startPageOf(settingsStore.get()).squelch ? START_PAGE() : NEW_TAB_PAGE());
const isNewTabPage = url => typeof url === "string" && [NEW_TAB_PAGE(), START_PAGE()].includes(url.replace(/#.*$/su, ""));
function holdAddressFocus(win, id, contents, { skipFirstNavigation = false } = {}) {
  let guarding = true;
  const active = () => !contents.isDestroyed() && win.tabManager.getState().activeTabId === id;
  const bounce = () => { if (guarding && active()) focusAddressBar(win); };
  // Deferred: a focus change made inside Chromium's own focus event is dropped.
  const onFocus = () => setTimeout(bounce, 0);
  // Keys that still reach the page in that first instant are passed on to the address bar.
  const clicked = (event, input) => {
    if (input.type === "mouseDown") return release();
    if (!guarding || input.type !== "keyDown" || !active()) return;
    const key = String(input.key ?? "");
    const primary = input.control || input.meta;
    // The text goes to the address bar with the focus message itself, so it can't arrive first.
    const typeIntoAddress = text => {
      event.preventDefault();
      if (win.fox.uiView.webContents.isDestroyed() || !text) return;
      win.fox.uiView.webContents.focus();
      win.fox.uiView.webContents.send("fox:focus-address", { text: text.slice(0, 2000) });
    };
    if (primary && !input.alt && !input.shift && key.toLowerCase() === "v") typeIntoAddress(clipboard.readText());
    else if (!primary && !input.alt && [...key].length === 1) typeIntoAddress(key);
  };
  // Only the new-tab page's own load is skipped. Counting "the first navigation" instead went wrong
  // when that load started before this was listening: the page you then went to counted as it, the
  // hold outlived it, and when it finished loading the address bar took the keyboard back with the
  // whole address selected.
  const navigated = (event, legacyUrl, isInPlace, isMainFrame) => {
    if ((event?.isMainFrame ?? isMainFrame) === false || (event?.isSameDocument ?? isInPlace) === true) return;
    const url = event?.url ?? legacyUrl;
    if (skipFirstNavigation && isNewTabPage(url)) return;
    release();
  };
  const loaded = () => { bounce(); setTimeout(release, 3000); };
  function release() {
    if (!guarding) return;
    guarding = false;
    if (contents.isDestroyed()) return;
    contents.off("focus", onFocus);
    contents.off("before-input-event", clicked);
    contents.off("did-start-navigation", navigated);
    contents.off("did-finish-load", loaded);
  }
  contents.on("focus", onFocus);
  contents.on("before-input-event", clicked);
  contents.on("did-start-navigation", navigated);
  contents.once("did-finish-load", loaded);
  contents.once("destroyed", release);
}

function openNewTab(win = currentWindow) {
  if (!win) return null;
  const id = win.tabManager.createTab();
  const contents = win.tabManager.getTabViews().find(item => item.id === id)?.view?.webContents;
  focusAddressBar(win);
  if (contents) holdAddressFocus(win, id, contents, { skipFirstNavigation: true });
  return id;
}

async function savePageAs() {
  const contents = tabManager.getActiveView()?.webContents;
  if (!contents || contents.isDestroyed() || !/^https?:/u.test(contents.getURL())) return;
  const base = (contents.getTitle() || "page").replace(/[\\/:*?"<>|\u0000-\u001f]+/gu, " ").trim().slice(0, 100) || "page";
  const { canceled, filePath } = await dialog.showSaveDialog(fox.window, {
    defaultPath: join(app.getPath("downloads"), `${base}.html`),
    filters: [{ name: "Web page, complete", extensions: ["html"] }]
  });
  if (canceled || !filePath || contents.isDestroyed()) return;
  try {
    await contents.savePage(filePath, "HTMLComplete");
    toast("Page saved");
  } catch {
    toast("Could not save the page");
  }
}

async function runCommand(name, value) {
  if (typeof name === "string" && name.startsWith("focus-") && focusCommand(name)) return;
  if (name === "new-tab") {
    openNewTab();
  } else if (name === "focus-address") {
    focusAddressBar();
  } else if (name === "welcome") {
    openWelcomeWindow();
  } else if (name === "view-source") {
    const { activeTabId } = tabManager.getState();
    if (activeTabId) tabManager.viewSource(activeTabId);
  } else if (name === "devtools") {
    const contents = tabManager.getActiveView()?.webContents;
    if (contents && !contents.isDestroyed()) {
      if (contents.isDevToolsOpened()) contents.closeDevTools();
      else contents.openDevTools({ mode: "detach" });
    }
  } else if (name === "print") {
    tabManager.getActiveView()?.webContents.print();
  } else if (name === "save-page") {
    await savePageAs();
  } else if (name === "fullscreen") {
    fox.window.setFullScreen(!fox.window.isFullScreen());
  } else if (name === "find-next" || name === "find-previous") {
    fox.uiView.webContents.send("fox:command", name);
  } else if (name === "command-bar" || name === "find" || name === "downloads") {
    fox.uiView.webContents.focus();
    fox.uiView.webContents.send("fox:command", name);
  } else if (name === "download-manager") {
    openDownloadsWindow();
  } else if (name === "download-links") {
    const { activeTabId } = tabManager.getState();
    if (activeTabId) await collectLinks(activeTabId);
  } else if (name === "workspace") {
    const target = cachedWorkspaces[value];
    if (target) {
      exitSplit();
      tabManager.switchWorkspace(target.id);
    }
  } else if (name === "sleep-others") {
    const { tabs, activeTabId } = tabManager.getState();
    const workspace = tabManager.getActiveWorkspace();
    await sleepTabsNow(tabs.filter(tab => tab.id !== activeTabId && tab.workspaceId === workspace && !tab.pinned).map(tab => tab.id));
  } else if (name === "exit-split") {
    exitSplit();
  } else if (name === "reader") {
    const { activeTabId } = tabManager.getState();
    if (activeTabId) await openReader(activeTabId);
  } else if (name === "picture-in-picture") {
    const contents = tabManager.getActiveView()?.webContents;
    if (contents) await pictureInPicture(contents);
  } else if (name === "zoom") {
    if (value) toast(`Zoom ${Math.round(value * 100)}%`);
  } else if (name === "zoom-in" || name === "zoom-out" || name === "zoom-reset") {
    zoomActive(name === "zoom-in" ? 1 : name === "zoom-out" ? -1 : 0);
  } else if (name === "settings") {
    openSettingsWindow();
  } else if (name === "bookmark") {
    const result = await toggleActiveBookmark();
    if (result.ok && result.saved) fox.uiView.webContents.send("fox:bookmark-saved", result.id);
    else toast(result.ok ? "Bookmark removed" : result.error);
  } else if (name === "bookmarks-manager") {
    openBookmarksWindow();
  } else if (name === "toggle-panel") {
    const panels = panelsOf(await settingsStore.load());
    const target = activePanel ?? (panels.some(item => item.id === lastPanel) ? lastPanel : panels[0]?.id);
    if (target) await showPanel(target);
    else fox.uiView.webContents.send("fox:command", "add-panel");
  } else if (name === "add-panel") {
    fox.uiView.webContents.send("fox:command", "add-panel");
  } else if (name === "reading-list-add") {
    const { activeTabId, tabs } = tabManager.getState();
    const tab = tabs.find(item => item.id === activeTabId);
    if (/^https?:/u.test(tab?.url ?? "")) await addToReadingList(tab.url, tab.title);
    else toast("Only web pages can go on the reading list");
  } else if (name === "qr-code") {
    const { activeTabId, tabs } = tabManager.getState();
    if (cachedPageToolsSettings.prefs.pageQr === false) toast("The page QR code is switched off in Settings");
    else showQrWindow(tabs.find(item => item.id === activeTabId)?.url);
  } else if (name === "fact-check") {
    const { activeTabId } = tabManager.getState();
    if (activeTabId) await startFactCheck(activeTabId);
  } else if (name === "restart-to-update") {
    restartToUpdate();
  } else if (name === "new-window") {
    await newBrowserWindow();
  } else if (name === "close-window") {
    fox.window.close();
  } else if (name === "move-to-new-window") {
    const { activeTabId } = tabManager.getState();
    if (activeTabId) await moveTabToWindow(activeTabId);
  } else if (name === "private") {
    await openPrivate();
  } else if (name === "close-private") {
    closePrivate();
  } else if (name === "mute-tab") {
    const { activeTabId } = tabManager.getState();
    if (activeTabId) toggleMute(activeTabId);
  } else if (name === "screenshot") {
    await startScreenshot();
  } else if (name === "translate") {
    const { activeTabId } = tabManager.getState();
    if (activeTabId) await translationAction(activeTabId, translationStates.get(activeTabId)?.state === "done" ? "original" : "translate");
  } else if (name === "group-tab") {
    const { activeTabId } = tabManager.getState();
    const groupId = activeTabId ? tabManager.groupTabs([activeTabId]) : null;
    if (groupId) promptGroupName(groupId);
    else toast("Pinned tabs can't be grouped");
  } else if (name === "privacy-report") {
    openShieldWindow();
  } else if (name === "history") {
    openHistoryWindow();
  } else if (name === "archived-tabs") {
    openArchiveWindow();
  } else if (name === "tidy-tabs") {
    await tidyTabs({ manual: true });
  } else if (name === "clear-data") {
    openHistoryWindow({ clear: true });
  } else if (name === "fill-login") {
    await fillLoginShortcut();
  } else if (name === "copy-url") {
    const result = copyActiveUrl();
    toast(result.ok ? "Link copied" : result.error);
  } else if (name === "toggle-bookmarks-bar") {
    // Like Chrome's Ctrl+Shift+B: switch between always showing the bar and showing it on new tabs only.
    const mode = appearanceOf(await settingsStore.load()).bookmarksBar;
    await setAppearance("bookmarksBar", mode === "always" ? "newtab" : "always");
  } else if (name === "toggle-vertical-tabs" || name === "toggle-sidebar" || name === "toggle-autohide") {
    const pref = name === "toggle-vertical-tabs" ? "verticalTabs" : name === "toggle-sidebar" ? "sidebarCollapsed" : "autoHideToolbars";
    await setUiPref(pref, !uiPrefs(await settingsStore.load())[pref]);
  } else if (name === "app-menu") {
    await showAppMenu();
  } else if (name === "pin-tab" || name === "unpin-tab") {
    const { activeTabId } = tabManager.getState();
    if (activeTabId) tabManager.pinTab(activeTabId, name === "pin-tab");
  } else if (name === "reopen-tab") {
    if (!(await reopenLastClosed())) toast("Nothing recently closed");
  } else if (name === "film-mode") {
    toggleFilmMode();
  }
}

// A normal window being closed (not by quitting): its tabs, so Ctrl+Shift+T can bring the window
// back. A window that closed because its last tab did is remembered as that tab.
function rememberClosedWindow(win) {
  const state = win.tabManager?.getState();
  if (!recentlyClosed || !state) return;
  // The last window closing quits Squelch; with session restore on, its tabs come back at the next
  // start anyway, and remembering it too would open them twice.
  const othersOpen = [...browserWindows].some(other => other !== win && !other.closed);
  if (!shouldRememberClosedWindow({ otherWindowsOpen: othersOpen, restoreSession: restoreSessionPref })) return;
  if (state.tabs.some(tab => tab.url)) recentlyClosed.add({ kind: "window", session: sessionFromState(state, win.split) });
  else {
    const last = win.tabManager.listClosedTabs()[0];
    if (last) recentlyClosed.add({ kind: "tab", url: last.url, title: last.title });
  }
}

// Ctrl+Shift+T: the newest of the tab last closed in this window and the window (or a closed window's
// last tab) last closed anywhere, as in Chrome. A private window only reopens its own tabs.
async function reopenLastClosed() {
  if (currentWindow?.isPrivate || !recentlyClosed) return Boolean(tabManager.reopenClosedTab());
  const choice = pickReopen(tabManager.listClosedTabs()[0] ?? null, recentlyClosed.latest());
  if (choice === "here") return Boolean(tabManager.reopenClosedTab());
  if (choice !== "elsewhere") return false;
  const entry = recentlyClosed.take();
  if (entry.kind === "tab") {
    tabManager.createTab(entry.url);
    return true;
  }
  const win = await createBrowserWindow();
  restoreTabs(entry.session);
  win.fox.window.focus();
  saveSession();
  return true;
}

// Every normal window is saved (private windows never are); the first one stays the main window.
const sessionWindows = () => [...browserWindows].filter(win => !win.isPrivate && !win.closed && win.tabManager);
const isOnlyNormalWindow = win => sessionWindows().length === 1 && sessionWindows()[0] === win;

function saveSession() {
  // With restore turned off, keep no record of open tabs on disk.
  if (!restoreSessionPref) return sessionStore?.schedule({ tabs: [] });
  if (!sessionWindows().length) return;
  // Reading every tab and its history is slow with many tabs, and this runs on every tab event,
  // so it happens when the store's timer (or a flush) asks for it.
  sessionStore?.schedule(() => currentSession());
}

function currentSession() {
  const windows = sessionWindows();
  // All closed, or closing with their last tab: keep what was saved.
  if (!windows.some(win => win.tabManager.getState().tabs.length)) return null;
  const sessionOf = win => sessionFromState(win.tabManager.getState(), win === currentWindow ? split : win.split, id => win.tabManager.getSessionHistory(id));
  const [first, ...rest] = windows;
  return { ...sessionOf(first), extraWindows: rest.map(sessionOf).filter(item => item.tabs.length) };
}

function restoreTabs(session) {
  currentWindow.started = true;
  if (!session.tabs.length) {
    tabManager.createTab();
    return;
  }
  const ids = session.tabs.map(tab => tabManager.createTab(tab.url, {
    background: true, lazy: true, title: tab.title, zoom: tab.zoom, pinned: tab.pinned, workspaceId: tab.workspaceId, lastUsedAt: tab.lastUsedAt, history: tab.history
  }));
  if (session.split) {
    split = { left: ids[session.split.left], right: ids[session.split.right], ratio: session.split.ratio ?? 0.5 };
    fox.setSplitRatio(split.ratio);
    // Both sides are on screen, so both need a page now.
    tabManager.wakeTab(split.left);
    tabManager.wakeTab(split.right);
  }
  (session.groups ?? []).forEach((group, index) => {
    const members = ids.filter((_id, tabIndex) => session.tabs[tabIndex].group === index);
    const groupId = tabManager.groupTabs(members, { name: group.name, color: group.color });
    if (groupId && group.collapsed) tabManager.updateGroup(groupId, { collapsed: true });
  });
  tabManager.activateTab(ids[session.activeIndex] ?? ids[0]);
}

// The Continue watching row's data: newest first, only what the page shows.
function watchingRow() {
  const films = (watchProgress?.recent(Infinity) ?? []).map(({ url, title, position, duration }) => ({ url, title, position, duration }));
  return withFilmCovers(films).slice(0, 6);
}

// The page's address carries the recent sites, so it only needs rebuilding when history or the search
// engine changed. Tab events used to rebuild it (sorting all of history) every time.
let newTabPageCache = { key: null, url: null };
async function newTabPageUrl() {
  // Continue watching: up to 6 long videos left unfinished, unless switched off (Settings > Films and video).
  const recent = historyStore?.recent(60) ?? [];
  const data = startPageData({ recent, films: watchingRow(), continueWatching: cachedPageToolsSettings.prefs.continueWatching !== false });
  const { recent: _sites, ...rest } = data;
  const key = `${historyStore?.revision?.() ?? "none"}|${searchSettings.engine.url}|${JSON.stringify(rest)}`;
  if (historyStore?.revision && newTabPageCache.key === key) return newTabPageCache.url;
  const url = pathToFileURL(join(here, "ui", "newtab.html"));
  url.href = currentNewTabPage();
  url.hash = encodeURIComponent(JSON.stringify({ ...data, search: searchSettings.engine.url }));
  newTabPageCache = { key, url: url.href };
  return url.href;
}

// The new tab page for a tab of this workspace. A private window's lists none of your history: the
// page gets its recent sites through its address, which a private tab must not see.
function newTabPageFor(workspaceId) {
  if (workspaceId !== PRIVATE_WORKSPACE) return newTabUrl;
  const url = new URL(currentNewTabPage());
  url.hash = encodeURIComponent(JSON.stringify({ recent: [], watching: [], search: searchSettings.engine.url, private: true }));
  return url.href;
}

function openSettingsWindow(section = null) {
  if (!settingsWindow || settingsWindow.isDestroyed()) {
    settingsWindow = new BrowserWindow({
      width: 980, height: 850, minWidth: 760, minHeight: 600,
      title: `${APP_NAME} Settings`,
      icon: ICON_PATH,
      backgroundColor: pageBackground(nativeTheme.shouldUseDarkColors),
      webPreferences: { preload: join(here, "preload-ui.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    settingsWindow.setMenuBarVisibility(false);
    settingsWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    settingsWindow.webContents.on("will-navigate", event => event.preventDefault());
    settingsWindow.on("closed", () => { settingsWindow = null; });
    void settingsWindow.loadFile(join(here, "ui", "settings.html"));
  }
  settingsWindow.show();
  if (typeof section === "string") {
    const send = () => settingsWindow?.webContents.send("fox:settings:focus", section);
    if (settingsWindow.webContents.isLoading()) settingsWindow.webContents.once("did-finish-load", send);
    else send();
  }
  return true;
}

// Weak/reused flags need every password decrypted (DPAPI), so they are worked out once per change to
// the saved logins (the store's revision) instead of every time the settings page is refreshed.
let credentialHealthCache = { revision: null, byId: new Map() };
async function credentialHealth() {
  const revision = credentialStore.revision?.();
  if (revision !== undefined && credentialHealthCache.revision === revision) return credentialHealthCache.byId;
  try {
    const byId = new Map(passwordHealth(await credentialStore.exportAll()).map(item => [item.id, item]));
    // exportAll waits for pending writes, so the revision may have moved: key by the one before the
    // read and the next call simply recomputes if it did.
    credentialHealthCache = { revision: revision ?? null, byId };
    return byId;
  } catch {
    return new Map(); // encryption unavailable: show no flags, and try again next time
  }
}

// What the settings page was last sent, so an unchanged state isn't serialized across IPC again.
let lastSettingsPush = "";

async function settingsState(settings = null) {
  settings ??= await settingsStore.load();
  return {
    sitePermissions: Object.entries(permissionManager?.decisions() ?? {}).flatMap(([origin, keys]) =>
      Object.entries(keys).map(([key, value]) => ({ origin, key, label: PERMISSION_LABELS[key] ?? key, value }))),
    focus: focusState(),
    boosts: cleanBoosts(settings.boosts),
    historySize: historyStore?.size() ?? 0,
    tabArchiveHours: archiveHours(settings.tabArchiveHours),
    tools: {
      sponsorCategories: sponsorCategoriesOf(settings),
      sponsorOptions: SPONSOR_CATEGORIES,
      youtubeSpeed: YOUTUBE_SPEEDS.includes(settings.youtubeSpeed) ? settings.youtubeSpeed : 1,
      youtubeSpeeds: YOUTUBE_SPEEDS,
      defaultZoom: defaultZoomOf(settings),
      zoomLevels: ZOOM_LEVELS,
      youtubeQuality: youtubeQualityOf(settings),
      youtubeQualities: YOUTUBE_QUALITIES,
      imageSearchEngine: validImageSearchEngine(settings.imageSearchEngine) ? settings.imageSearchEngine : "lens",
      imageSearchEngines: IMAGE_SEARCH_ENGINES,
      cookieRules: cookieBlocker ? cookieBlocker.cosmeticSize + cookieBlocker.size : 0,
      forceDarkActive
    },
    memorySaver: {
      minutes: SLEEP_AFTER_MINUTES.includes(settings.memorySaverMinutes) ? settings.memorySaverMinutes : DEFAULT_SLEEP_MINUTES,
      options: SLEEP_AFTER_MINUTES,
      neverSleep: settings.neverSleepSites ?? []
    },
    certExceptions: (settings.certExceptions ?? []).map(({ host, fingerprint }) => ({ host, fingerprint })),
    blocker: {
      ready: Boolean(contentBlocker), basicRules: contentBlocker?.full === false, hosts: contentBlocker?.size ?? 0, updatedAt: blockerListsUpdatedAt,
      allowlist: settings.blockerAllowlist ?? [],
      popupAllowlist: settings.popupAllowlist ?? []
    },
    ui: uiPrefs(settings),
    // Which start page opens in a new tab. ownPage: the name of one more that this edition brings, or null.
    startPage: { ...startPageOf(settings), ownPage: OWN_PAGE_NAME },
    credentials: await (async () => {
      const list = await credentialStore.list();
      const byId = await credentialHealth();
      return list.map(item => ({ ...item, weak: Boolean(byId.get(item.id)?.weak), reused: Boolean(byId.get(item.id)?.reused) }));
    })(),
    neverSaveLogins: settings.neverSaveLogins ?? [],
    appearance: { ...appearanceOf(settings), accents: Object.entries(ACCENTS).map(([id, accent]) => ({ id, name: accent.name, color: accent.dark[0] })) },
    privacy: { httpExceptions: settings.httpExceptions ?? [], dns: secureDnsPrefs(settings), dnsOptions: SECURE_DNS.map(({ id, name }) => ({ id, name })) },
    search: {
      engine: searchPrefs(settings).engine.id,
      engines: SEARCH_ENGINES.map(({ id, name }) => ({ id, name })),
      keywords: searchPrefs(settings).keywords
    },
    translation: {
      ...translationPrefs(settings),
      packs: await translationService?.packs().catch(() => []) ?? []
    },
  };
}

function tabMinutesLeft(win, tab) {
  const contents = win.tabManager.getTabViews().find(item => item.id === tab.id)?.view?.webContents;
  return contents && !contents.isDestroyed() ? filmMinutes.minutesFor(contents.id, progressKey(tab.url)) : null;
}

// "Nine Floors Down" for a tab on an unfinished film, where the page says "Watch Nine Floors Down Full Movie".
function tabFilmName(tab) {
  if (!tab.url || !tab.title || tab.workspaceId === PRIVATE_WORKSPACE || cachedPageToolsSettings.prefs.hideViewing) return null;
  return watchProgress?.get(tab.url) ? filmTitle({ title: tab.title, url: tab.url }).title || null : null;
}

async function browserState(win = currentWindow, saved = null) {
  if (!win) return { tabs: [], groups: [] };
  const state = win.tabManager.getState();
  const winSplit = win === currentWindow ? split : win.split;
  const winPanel = win === currentWindow ? activePanel : win.panel?.activePanel ?? null;
  saved ??= await settingsStore.load();
  return {
    ...state,
    defaultZoom,
    tabs: await Promise.all(state.tabs.map(async tab => {
      const view = tabManager.getTabViews().find(item => item.id === tab.id)?.view;
      const view2 = view?.webContents;
      const site = (() => { try { return siteOf(new URL(tab.url).hostname); } catch { return ""; } })();
      return {
        ...tab,
        blockedCount: view2 ? networkTotal(shieldPage(view2.id).counts) : 0,
        shield: {
          ...(view2 ? shieldPage(view2.id) : { counts: {}, domains: [], document: 0 }),
          enabled: Boolean(site) && !(saved.blockerAllowlist ?? []).includes(site),
          blockerReady: Boolean(contentBlocker),
          basicRules: contentBlocker?.full === false,
          blockingEnabled: uiPrefs(saved).contentBlocking,
          fingerprint: uiPrefs(saved).fingerprintProtection && !(saved.blockerAllowlist ?? []).includes(site),
          cookieBanners: uiPrefs(saved).cookieBanners && !(saved.blockerAllowlist ?? []).includes(site),
          overlayBlocker: uiPrefs(saved).overlayBlocker,
          popupsAllowed: (saved.popupAllowlist ?? []).includes(site),
          httpsOnly: uiPrefs(saved).httpsOnly, gpc: uiPrefs(saved).gpc
        },
        readable: Boolean(view2 && readableContents.has(view2.id)),
        unresponsive: Boolean(view2 && unresponsiveContents.has(view2.id)),
        mediaCount: view2 ? mediaLog.list(view2.id).length : 0,
        videoSite: isVideoSite(tab.url),
        videoPage: isVideoPageUrl(tab.url),
        canDownloadVideo: canTryDownload(tab.url),
        film: filmState(view2),
        minutesLeft: tabMinutesLeft(win, tab),
        filmName: tabFilmName(tab),
        blocking: Boolean(site) && Boolean(contentBlocker) && uiPrefs(saved).contentBlocking && !(saved.blockerAllowlist ?? []).includes(site),
        blockingSite: site,
        bookmarked: (saved.bookmarks ?? []).some(item => item.url === tab.url),
        logins: (() => {
          const found = loginsFor(tab.url);
          const page = view2 ? loginPages.get(view2.id) : null;
          return { saved: found.exact.length + found.related.length, form: Boolean(page?.login), signup: Boolean(page?.signup), otp: Boolean(page?.otp), totp: [...found.exact, ...found.related].filter(item => item.hasTotp).length };
        })(),
        popupNotice: popupNoticeFor(tab.id, view2 ? shieldPage(view2.id).document : 0),
        loginOffer: (({ origin, username, action } = {}) => (origin ? { origin, username, action } : null))(loginOffers.get(tab.id)),
        passwordSuggestion: passwordSuggestions.get(tab.id)?.password ?? null,
        translation: translationView(tab.id, saved),
      };
    })),
    bookmarks: saved.bookmarks ?? [],
    // While viewing details are hidden, the command bar shows only the site for these addresses.
    hiddenFilms: hiddenFilms(uiPrefs(saved).hideViewing, () => watchProgress?.recent(Infinity) ?? []),
    archivedTabs: win.isPrivate ? [] : archivedTabs(),
    bookmarkBar: barEntries(saved.bookmarks ?? []),
    sound: soundTabs(),
    savedGroups: (saved.savedGroups ?? []).map(({ id, name, color, tabs }) => ({ id, name, color, count: tabs?.length ?? 0 })),
    workspaces: workspacesOf(saved),
    privateTabs: state.tabs.filter(tab => tab.workspaceId === PRIVATE_WORKSPACE).length,
    privateWindow: win.isPrivate,
    factCheckReady: factCheckReady(),
    codingTools: codingToolsState(),
    extensions: win.isPrivate ? [] : toolbarExtensions(),
    extensionsInstalled: extensionsInstalled(),
    extensionPartition: win.isPrivate ? null : extensionPartitionFor(state.activeWorkspace ?? win.tabManager.getActiveWorkspace()),
    webStorePage: !win.isPrivate && isWebStoreDetailPage(state.tabs.find(tab => tab.id === state.activeTabId)?.url ?? ""),
    windowCount: browserWindows.size,
    panels: panelsOf(saved).map(panel => ({ ...panel, favicon: panelFavicons.get(panel.id) ?? "" })),
    activePanel: winPanel,
    panelWidth: winPanel ? win.fox?.panelBounds?.()?.width ?? panelWidth(saved) : 0,
    split: winSplit,
    peek: win.peek?.state() ?? null,
    ui: { ...uiPrefs(saved), ...appearanceOf(saved) },
    update: updateSummary(),
    panelRight: win.fox?.panelBounds?.()?.right ?? 0,
    focus: focusState(),
    shortcuts: SHORTCUTS
  };
}

// Settings that arrived from another PC: refresh what Squelch keeps in memory.
// DRM edition (castLabs' Electron): get Widevine ready in the background so Netflix, Disney+,
// Spotify and other protected services can play. Plain Electron has no components API: nothing to do.
async function readyWidevine() {
  const electronModule = await import("electron");
  const components = electronModule.components ?? electronModule.default?.components;
  if (typeof components?.whenReady !== "function") return;
  try {
    await components.whenReady();
  } catch (error) {
    console.error("Widevine couldn't be prepared:", error?.message ?? error);
  }
}

async function applySyncedSettings() {
  const settings = await settingsStore.load();
  restoreSessionPref = uiPrefs(settings).restoreSession;
  defaultZoom = defaultZoomOf(settings);
  await applyPrivacySettings().catch(() => {});
  await refreshBlockerSettings().catch(() => {});
  void loadContentBlocker().catch(() => {});
  await applyAppearance().catch(() => {});
  void publishBrowserState();
}

// The settings-derived values that hot paths (menus, request filters, page tools) read without
// waiting. Recomputed from the saved settings after every settings write (see the subscription at
// startup), so they can no longer drift from what is on disk.
function refreshSettingsCaches(current) {
  cachedWorkspaces = workspacesOf(current);
  searchSettings = searchPrefs(current);
  cachedMutedSites = current.mutedSites ?? [];
  cachedPageToolsSettings = { prefs: uiPrefs(current), blockerAllowlist: current.blockerAllowlist ?? [], popupAllowlist: current.popupAllowlist ?? [], redditFilters: current.redditFilters ?? {},
    redditTags: cleanUserTags(current.redditTags), imageSearchEngine: validImageSearchEngine(current.imageSearchEngine) ? current.imageSearchEngine : "lens" };
  cachedNeverSleep = current.neverSleepSites ?? [];
  cachedCertExceptions = current.certExceptions ?? [];
  restoreSessionPref = uiPrefs(current).restoreSession;
  defaultZoom = defaultZoomOf(current);
}

// Tab events (loading, title, favicon, shield counts) arrive in bursts. They are folded into one push
// a frame or two later, so the tab strip still feels live; everything else keeps the ~400 ms
// scheduleStatePublish() debounce.
let tabPublishTimer = null;
function scheduleTabStatePush() {
  if (tabPublishTimer) return;
  tabPublishTimer = setTimeout(() => {
    tabPublishTimer = null;
    void publishBrowserState({ tabsOnly: true });
  }, 24);
}

// tabsOnly: the push comes from tab activity alone, so the settings page has nothing new to show.
async function publishBrowserState({ tabsOnly = false } = {}) {
  if (tabManager) void wipePrivateIfClosed();
  paintWindows();
  // Read once per publish: every window below shares this copy.
  let current = null;
  if (settingsStore) {
    current = await settingsStore.load();
    refreshBoosts(current);
    refreshSettingsCaches(current);
  }
  for (const win of [...browserWindows]) {
    const state = await browserState(win, current);
    if (win.closed || win.fox.uiView.webContents.isDestroyed()) continue;
    try {
      win.fox.uiView.webContents.send("fox:state", state);
    } catch {
      // The window closed while its state was being built.
    }
  }
  if (!tabsOnly && settingsWindow && !settingsWindow.isDestroyed()) {
    const next = await settingsState(current);
    const text = JSON.stringify(next);
    if (text !== lastSettingsPush && !settingsWindow.isDestroyed()) {
      lastSettingsPush = text;
      settingsWindow.webContents.send("fox:settings:state", next);
    }
  }
  if (bookmarksWindow && !bookmarksWindow.isDestroyed()) publishBookmarksSoon();
}


function registerIpc() {
  // The browser chrome (ui/index.html) of the window the message came from; routeIpcToSenderWindow has
  // already switched `fox` to it. Tab control and the full browser state are for the chrome only.
  const fromUi = event => senderIs(event, fox?.uiView.webContents);
  ctx.fromUi = fromUi;
  ipcMain.handle("fox:get-state", event => (fromUi(event) ? browserState() : null));
  // Page tools (preload-page-tools.cjs) ask synchronously, before the page's scripts run.
  ipcMain.on("fox:page-tools:config", (event, url) => {
    let site = "";
    try { site = siteOf(new URL(String(url)).hostname); } catch { /* not a web page */ }
    const full = tabManager.getTabIdForWebContents(event.sender)
      ? pageToolsConfig({ url: String(url), site, sessionSecret: PAGE_TOOLS_SESSION, videoSpeeds, testing: Boolean(process.env.FOX_E2E_OUT), ...cachedPageToolsSettings })
      : null;
    // An embedded frame (a player inside the page) only runs the video tools.
    event.returnValue = event.senderFrame && event.senderFrame !== event.sender.mainFrame ? frameConfig(full) : full;
  });
  registerYouTubeIpc();
  // A stream list a page's player loaded under any name (the page tools saw it start with #EXTM3U).
  ipcMain.on("fox:media:found", (event, url) => {
    const contents = event.sender;
    if (typeof url !== "string" || url.length > 4096 || !tabManager.getTabIdForWebContents(contents)) return;
    const media = classifyMedia({ url, pageUrl: contents.getURL(), statusCode: 200, responseHeaders: { "content-type": ["application/vnd.apple.mpegurl"] } });
    const frame = event.senderFrame;
    const via = frame ? { processId: frame.processId, routingId: frame.routingId } : null;
    if (media && mediaLog.add(contents.id, { ...media, pageTitle: contents.getTitle(), referrer: frame?.url || contents.getURL(), via })) scheduleStatePublish();
  });
  // Overlays the page-tools blocker removed: counted with Shield's "banners closed", a few per page at most.
  const overlayCounts = new WeakMap();
  ipcMain.on("fox:page-tools:overlay", (event, count) => {
    const total = Math.min(5, Math.floor(Number(count)));
    if (!(total >= 1) || !tabManager.getTabIdForWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) return;
    const document = shieldPage(event.sender.id).document;
    const seen = overlayCounts.get(event.sender);
    const used = seen?.document === document ? seen.count : 0;
    const allowed = Math.min(total, 10 - used);
    if (allowed <= 0) return;
    overlayCounts.set(event.sender, { document, count: used + allowed });
    for (let index = 0; index < allowed; index++) recordShieldEvent(event.sender.id, "cookies", null, event.sender.session === session.fromPartition(PRIVATE_PARTITION));
    scheduleStatePublish();
  });
  // Reddit user tags: a short coloured label per username, kept in settings and shown on every Reddit page.
  ipcMain.handle("fox:reddit-tags:set", async (event, user, text, color) => {
    let host = "";
    try { host = new URL(event.senderFrame?.url ?? event.sender.getURL()).hostname; } catch { /* not a page */ }
    if (!tabManager.getTabIdForWebContents(event.sender) || !isRedditHost(host) || cachedPageToolsSettings.prefs.redditUserTags === false) return null;
    const { redditTags } = await settingsStore.update("redditTags", saved => setUserTag(saved, String(user ?? "").slice(0, 60), String(text ?? "").slice(0, 80), color));
    cachedPageToolsSettings = { ...cachedPageToolsSettings, redditTags };
    return redditTags;
  });
  // The JSON viewer's copy buttons.
  ipcMain.on("fox:page-tools:copy", (event, text) => {
    if (!tabManager.getTabIdForWebContents(event.sender) || typeof text !== "string" || text.length > 20_000_000) return;
    clipboard.writeText(text);
    toast("Copied");
  });
  ipcMain.handle("fox:qr:details", event => {
    if (!isFromPage(event, QR_PAGE())) return null;
    return qrPages.get(new URL(event.senderFrame.url).hash.slice(1)) ?? null;
  });
  ipcMain.handle("fox:settings:set-image-search-engine", async (event, engine) => {
    if (event.sender !== settingsWindow?.webContents || !validImageSearchEngine(engine)) return { ok: false };
    await settingsStore.patch({ imageSearchEngine: engine });
    cachedPageToolsSettings = { ...cachedPageToolsSettings, imageSearchEngine: engine };
    return { ok: true };
  });
  ipcMain.on("fox:page-tools:speed", (event, speed) => {
    const value = Number(speed);
    if (!tabManager.getTabIdForWebContents(event.sender) || !(value >= 0.1 && value <= 16)) return;
    try {
      const site = siteOf(new URL(event.senderFrame?.url ?? event.sender.getURL()).hostname);
      if (site) videoSpeeds.set(site, value);
    } catch { /* not a web page */ }
  });
  // A shortcut the page let pass (see PAGE_FIRST_COMMANDS); only the active tab of a window may ask.
  ipcMain.on("fox:page-tools:shortcut", (event, name) => {
    if (!PAGE_FIRST_COMMANDS.includes(name)) return;
    const win = [...browserWindows].find(item => !item.closed && item.tabManager.getTabIdForWebContents(event.sender));
    if (!win || win.tabManager.getTabIdForWebContents(event.sender) !== win.tabManager.getState().activeTabId) return;
    useWindow(win);
    void runCommand(name);
  });
  // The "Download this video" button on a player: a plain video file goes straight to the download
  // list; anything else opens the video downloader's quality picker for the page.
  ipcMain.on("fox:page-tools:video-download", (event, source) => {
    const tabId = tabManager.getTabIdForWebContents(event.sender);
    if (!tabId || cachedPageToolsSettings.prefs.videoButton === false) return;
    const pageUrl = event.sender.getURL();
    const frameUrl = event.senderFrame?.url || pageUrl;
    if (!canTryDownload(pageUrl) || !canTryDownload(frameUrl)) {
      toast("This service is DRM-protected, so its videos can't be downloaded.");
      return;
    }
    const plan = planVideoDownload({ source: typeof source === "string" ? source.slice(0, 4096) : "", onVideoSite: isVideoSite(pageUrl) || isVideoSite(frameUrl) });
    if (plan.mode === "finder") {
      fox?.uiView.webContents.send("fox:video-find");
      return;
    }
    const workspaceId = tabManager.getState().tabs.find(tab => tab.id === tabId)?.workspaceId;
    const added = downloadManager.add({ url: plan.url, referrer: frameUrl, partition: partitionFor(workspaceId) ?? null, isPrivate: workspaceId === PRIVATE_WORKSPACE });
    if (added) {
      fox?.uiView.webContents.send("fox:downloads-started");
      toast(`Downloading ${added.fileName}`);
    }
  });
  // --- Resume where you stopped / Continue watching (watch-progress.mjs; preload-page-tools.cjs asks) ---
  // The page a video belongs to is the tab's top page, read here from the tab itself, never from what a
  // frame says. Private tabs are never recorded and never get a position; YouTube is skipped by the store.
  const fromWatchPage = event => {
    const tabId = tabManager.getTabIdForWebContents(event.sender);
    if (!watchProgress || !tabId || !event.senderFrame || cachedPageToolsSettings.prefs.resumeVideos === false) return null;
    if (tabManager.getState().tabs.find(tab => tab.id === tabId)?.workspaceId === PRIVATE_WORKSPACE) return null;
    if (event.sender.session === session.fromPartition(PRIVATE_PARTITION)) return null;
    return event.sender.mainFrame.url || null;
  };
  ipcMain.on("fox:watch:save", (event, data) => {
    const url = fromWatchPage(event);
    if (!url) return;
    if (typeof data?.playing === "boolean") filmMinutes.report(event.sender.id, progressKey(url), data.playing ? filmTimes(data).left : null);
    const result = watchProgress.record({ url, title: event.sender.getTitle(), position: Number(data?.position), duration: Number(data?.duration), settled: data?.settled === true, startOver: data?.startOver === true });
    // A new tab opened next must already list this place.
    if (result !== "ignored" && result !== "kept") void newTabPageUrl().then(next => { newTabUrl = next; });
  });
  ipcMain.handle("fox:watch:position", (event, duration) => {
    const url = fromWatchPage(event);
    const saved = url ? watchProgress.get(url) : null;
    if (!saved) return null;
    // The same tolerance as in the page: a long video beside the film must not use up the choice.
    const fits = !(Number(duration) > 0) || Math.abs(saved.duration - Number(duration)) <= 30;
    return withOpenChoice(withBarChoice({ position: saved.position, duration: saved.duration }, url, fits), url, fits);
  });
  // The x on a Continue watching card; only Squelch's new tab page may ask.
  ipcMain.handle("fox:watch:remove", async (event, url) => {
    if (!(isFromPage(event, NEW_TAB_PAGE()) || isFromPage(event, START_PAGE())) || !watchProgress || typeof url !== "string" || url.length > 4096) return false;
    // Already gone counts as done: the page drops the card either way.
    if (watchProgress.remove(url)) await refreshStartPages({ dropNames: true, asker: event.sender });
    return true;
  });
  ipcMain.on("fox:page-tools:history", (event, direction) => {
    const id = tabManager.getTabIdForWebContents(event.sender);
    if (!id) return;
    if (direction === "forward") tabManager.goForward(id);
    else tabManager.goBack(id);
  });
  ipcMain.handle("fox:create-tab", async event => {
    if (!fromUi(event)) return null;
    const id = openNewTab();
    await publishBrowserState();
    return id;
  });
  ipcMain.handle("fox:activate-tab", async (event, id) => {
    if (!fromUi(event)) return false;
    const ok = tabManager.activateTab(id);
    await publishBrowserState();
    return ok;
  });
  ipcMain.handle("fox:close-tab", async (event, id) => {
    if (!fromUi(event)) return false;
    const ok = tabManager.closeTab(id);
    await publishBrowserState();
    return ok;
  });
  ipcMain.handle("fox:navigate", async (event, { id, url } = {}) => {
    if (!fromUi(event)) return false;
    let parsed = null;
    try { parsed = typeof url === "string" ? resolveInput(url, searchSettings) : null; } catch { parsed = null; }
    if (!parsed) return false;
    const ok = tabManager.navigate(id, parsed.href);
    await publishBrowserState();
    return ok;
  });
  for (const [channel, action] of [["fox:go-back", "goBack"], ["fox:go-forward", "goForward"], ["fox:reload", "reload"]]) {
    ipcMain.handle(channel, (event, id) => fromUi(event) && tabManager[action](id));
  }
  ipcMain.handle("fox:toggle-bookmark", async (event, tabId) => {
    if (event.sender !== fox.uiView.webContents || tabManager.getState().activeTabId !== tabId) return { ok: false };
    const tab = tabManager.getState().tabs.find(item => item.id === tabId);
    if (!tab?.url) return { ok: false, error: "Navigate to a page before bookmarking." };
    try { return await toggleActiveBookmark(); } catch (error) { return { ok: false, error: error.message }; }
  });
  ipcMain.handle("fox:run-command", (event, name) => {
    if (event.sender !== fox.uiView.webContents || (!Object.hasOwn(SHORTCUTS, name) && !["reopen-tab", "pin-tab", "unpin-tab", "picture-in-picture", "exit-split", "sleep-others", "download-manager", "download-links", "bookmarks-manager", "fill-login", "history", "clear-data", "group-tab", "translate", "screenshot", "mute-tab", "private", "close-private", "new-window", "close-window", "move-to-new-window", "restart-to-update", "fact-check", "new-tab", "focus-address", "reading-list-add", "toggle-panel", "add-panel", "toggle-sidebar", "app-menu", "command-bar", "find", "zoom-in", "zoom-out", "zoom-reset", "welcome", "privacy-report", "tidy-tabs", "qr-code"].includes(name))) return false;
    void runCommand(name);
    return true;
  });
  ipcMain.handle("fox:set-chrome", (event, chrome) => event.sender === fox.uiView.webContents && fox.setChrome(chrome));
  ipcMain.handle("fox:find", (event, { text, forward = true, findNext = false } = {}) => {
    const contents = tabManager.getActiveView()?.webContents;
    if (event.sender !== fox.uiView.webContents || !contents || typeof text !== "string" || !text || text.length > 500) return null;
    return contents.findInPage(text, { forward: forward !== false, findNext: findNext === true });
  });
  ipcMain.handle("fox:stop-find", event => {
    if (event.sender !== fox.uiView.webContents) return false;
    tabManager.getActiveView()?.webContents.stopFindInPage("keepSelection");
    return true;
  });
  ipcMain.handle("fox:set-overlay", (event, { open, refocusPage = true, keepFocus = false } = {}) => {
    if (event.sender !== fox.uiView.webContents) return false;
    fox.setOverlay(open === true);
    // Showing auto-hidden toolbars on hover must not take the keyboard from the page.
    if (keepFocus === true) return true;
    // Re-stacking views can drop keyboard focus; hand it to whichever layer should have it.
    if (open === true || refocusPage === false) fox.uiView.webContents.focus();
    else if (currentWindow?.peek?.state()) currentWindow.peek.focus();
    else tabManager.getActiveView()?.webContents.focus?.();
    return true;
  });
  // The command bar dims the window; Windows' own buttons are drawn above it and have to be told.
  ipcMain.on("fox:caption-dimmed", (event, dimmed) => {
    if (fromUi(event)) fox.setCaptionDimmed(dimmed === true);
  });
  // Toasts: the browser UI sends what to show; the toast view sends its size, clicks and hovers.
  ipcMain.on("fox:toast:show", (event, snapshot) => {
    const win = [...browserWindows].find(item => item.fox.uiView.webContents === event.sender);
    if (!win?.toast) return;
    if (snapshot) win.toast.show(snapshot);
    else win.toast.hide();
  });
  for (const channel of ["fox:toast:size", "fox:toast:click", "fox:toast:hover"]) {
    ipcMain.on(channel, (event, payload) => {
      const win = [...browserWindows].find(item => item.toast?.owns(event.sender));
      win?.toast.receive(channel, payload);
    });
  }
  registerPeek();
  ipcMain.handle("fox:permission-answer", (event, { id, allow, remember } = {}) =>
    fromUi(event) && permissionManager.answer(String(id), allow === true, remember !== false));
  ipcMain.handle("fox:permissions:list", event => (fromUi(event) ? permissionManager.pending().map(item => ({
    ...item, labels: item.keys.map(key => PERMISSION_LABELS[key] ?? key)
  })) : []));
  ipcMain.handle("fox:toggle-site-blocking", (event, tabId) => (fromUi(event) ? toggleSiteBlocking(tabId) : { ok: false }));
  ipcMain.handle("fox:toggle-popups-allowed", (event, tabId) => (fromUi(event) && typeof tabId === "string" ? togglePopupAllowed(tabId) : { ok: false }));
  ipcMain.handle("fox:clear-site-data", (event, tabId) => (fromUi(event) && typeof tabId === "string" ? clearSiteData(tabId) : { ok: false }));
  ipcMain.handle("fox:error:details", (event, token) => {
    if (!isFromPage(event, ERROR_PAGE())) return null;
    const info = errorPages.get(token);
    if (!info) return null;
    const { contentsId, fingerprint, ...visible } = info;
    return visible;
  });
  ipcMain.handle("fox:error:accept-risk", (event, token) =>
    isFromPage(event, ERROR_PAGE()) ? acceptCertificateRisk(token) : false);
  ipcMain.handle("fox:error:start-page", event => {
    if (!isFromPage(event, ERROR_PAGE())) return false;
    void startPageFor(event.sender).then(url => event.sender.loadURL(url)).catch(() => {});
    return true;
  });
  ipcMain.handle("fox:reader:article", (event, token) => {
    if (!isFromPage(event, READER_PAGE())) return null;
    const article = readerArticles.get(token) ?? null;
    readerArticles.delete(token);
    return article;
  });
  ipcMain.handle("fox:workspace-menu", event => fromUi(event) && showWorkspaceMenu());
  ipcMain.handle("fox:switch-workspace", (event, id) => {
    if (!fromUi(event) || !cachedWorkspaces.some(item => item.id === id)) return false;
    exitSplit();
    return tabManager.switchWorkspace(id);
  });
  ipcMain.handle("fox:create-workspace", (event, name) => (fromUi(event) ? createWorkspace(name) : { ok: false }));
  ipcMain.handle("fox:rename-workspace", (event, name) => (fromUi(event) ? renameWorkspace(tabManager.getActiveWorkspace(), name) : { ok: false }));
  ipcMain.handle("fox:split-with", (event, id) => fromUi(event) && startSplit(id));
  ipcMain.handle("fox:split-bounds", event => fromUi(event) ? fox.splitBounds() : null);
  ipcMain.handle("fox:split-ratio", (event, ratio) => {
    if (!fromUi(event) || !split || !Number.isFinite(ratio) || ratio < 0.1 || ratio > 0.9) return false;
    fox.setSplitRatio(ratio);
    split.ratio = fox.splitRatio;
    saveSession();
    return true;
  });
  ipcMain.handle("fox:suggest", async (event, query) => {
    if (!fromUi(event) || typeof query !== "string") return [];
    // An empty box offers the sites visited most.
    if (!query.trim()) return historyStore.recent(5).map(item => ({ ...item, kind: "top" }));
    const bookmarks = (await settingsStore.load()).bookmarks ?? [];
    const asBookmark = ({ url, title, folder }) => ({ url, title, folder: folder ?? "", kind: "bookmark" });
    // "@bookmarks …" or "* …" searches bookmarks only.
    const scoped = bookmarkQuery(query.slice(0, 200));
    if (scoped.only) return searchBookmarks(bookmarks, scoped.query, 10).map(asBookmark);
    // "yt fox" first offers the keyword search itself, like Chrome's site search.
    const keyword = keywordSearch(query, searchSettings.keywords);
    const found = keyword ? [{ url: fillTemplate(keyword.url, keyword.query), title: `Search ${keyword.name} for “${keyword.query}”`, kind: "search" }] : [];
    // Matching bookmarks come before history, as in Chrome.
    const marked = searchBookmarks(bookmarks, scoped.query, 3).filter(item => item.score > 0).map(asBookmark);
    const seen = new Set(marked.map(item => item.url));
    const visited = historyStore.suggest(query.slice(0, 200), 8).filter(item => !seen.has(item.url));
    return [...found, ...marked, ...visited].slice(0, 7);
  });
  // Search phrases from DuckDuckGo, asked for separately so history suggestions never wait on them.
  ipcMain.handle("fox:suggest-search", async (event, query) => {
    if (!fromUi(event) || typeof query !== "string") return [];
    const isPrivate = Boolean(windowForContents(event.sender)?.isPrivate);
    const enabled = uiPrefs(await settingsStore.load()).searchSuggestions;
    if (!shouldFetchSuggestions({ query, enabled, isPrivate })) return [];
    if (keywordSearch(query, searchSettings.keywords)) return [];
    suggestionService ??= createSuggestionService({ fetchImpl: (url, init) => net.fetch(url, init), ...(process.env.FOX_SUGGEST_URL ? { endpoint: process.env.FOX_SUGGEST_URL } : {}) });
    const phrases = await suggestionService(query.trim());
    return phrases.map(phrase => ({ url: fillTemplate(searchSettings.engine.url, phrase), title: phrase, kind: "search" }));
  });
  ipcMain.handle("fox:move-tab", (event, { id, index } = {}) => fromUi(event) && tabManager.moveTab(id, index));
  ipcMain.handle("fox:tab-preview", (event, id) => (fromUi(event) && typeof id === "string" ? tabPreviews.get(id) ?? null : null));
  // The pointer reached the tab strip: refresh the picture of the tab being shown.
  ipcMain.handle("fox:tab-preview-refresh", event => {
    if (!fromUi(event) || !currentWindow) return false;
    void captureTabPreview(currentWindow, currentWindow.tabManager.getState().activeTabId);
    return true;
  });
  // A tab dropped outside every Squelch window opens in a new window there; dropped on another
  // window's tab strip, it moves into that window.
  ipcMain.handle("fox:detach-tab", (event, { id, x, y } = {}) => fromUi(event) && typeof id === "string"
    && moveTabToWindow(id, null, { position: Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null }));
  ipcMain.handle("fox:receive-tab", (event, { id, index } = {}) => {
    // windowForContents also knows pages, so ask for the browser UI itself first.
    const target = fromUi(event) ? windowForContents(event.sender) : null;
    return Boolean(target) && typeof id === "string" && moveTabToWindow(id, target, { index: Number.isInteger(index) ? index : null });
  });
  registerTabGroups();
  registerPanels();
  ipcMain.handle("fox:tab-menu", (event, id) => fromUi(event) && showTabMenu(id));
  ipcMain.handle("fox:downloads:list", event => (fromUi(event) ? downloadManager.list() : []));
  const fromDownloads = event => event.sender === downloadsWindow?.webContents;
  const fromUiOrDownloads = event => fromUi(event) || fromDownloads(event);
  registerBookmarksManager();
  registerHistoryPage();
  registerShield();
  registerPopupBlocker();
  registerTabArchive();
  // Messages from the password helper beside each page: only a tab's top frame, on a web address.
  const loginSource = event => {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null;
    const tabId = tabManager.getTabIdForWebContents(event.sender);
    const origin = originOfUrl(event.senderFrame.url);
    return tabId && /^https?:/u.test(origin) ? { tabId, id: event.sender.id, origin } : null;
  };
  ctx.loginSource = loginSource;
  registerScreenshots();
  registerSound();
  registerFilmMode({ scheduleStatePublish });
  registerFocus();
  registerBoosts();
  ipcMain.handle("fox:downloads:open-manager", event => fromUiOrDownloads(event) && openDownloadsWindow());
  ipcMain.handle("fox:downloads:state", event => (fromDownloads(event)
    ? { list: downloadManager.list(), settings: downloadSettings(), afterAll: afterAllAction, speedLimits: SPEED_LIMITS, afterActions: AFTER_ACTIONS }
    : null));
  ipcMain.handle("fox:downloads:add-url", (event, { url, held = false } = {}) => {
    if (!fromUiOrDownloads(event) || typeof url !== "string") return null;
    // A link pasted while an expired download waits for its new address is that address.
    const refreshed = held === true ? null : downloadManager.catchRefresh({ url: url.trim() });
    if (refreshed) {
      toast(`Squelch picked up the new address and resumed ${refreshed.download.fileName}`);
      return refreshed.download;
    }
    return downloadManager.add({ url: url.trim(), held: held === true });
  });
  // "Refresh address" on an expired download: open the page it came from (or ask for it) and wait for the new link.
  ipcMain.handle("fox:downloads:refresh", async (event, id) => {
    if (!fromDownloads(event) || typeof id !== "string") return { ok: false };
    const item = downloadManager.armRefresh(id);
    if (!item) return { ok: false };
    const partition = typeof item.partition === "string" ? item.partition : "";
    const workspaceId = partition === PRIVATE_PARTITION ? PRIVATE_WORKSPACE : partition.startsWith("persist:fox-ws-") ? partition.slice("persist:fox-ws-".length) : DEFAULT_WORKSPACE;
    if (/^https?:\/\//iu.test(item.referrer)) {
      if (workspaceId === PRIVATE_WORKSPACE) await openPrivate(item.referrer);
      else {
        const win = [...browserWindows].find(entry => !entry.closed && !entry.isPrivate);
        if (win) {
          useWindow(win);
          win.tabManager.createTab(item.referrer, workspaceId === DEFAULT_WORKSPACE ? {} : { workspaceId });
          win.fox.window.focus();
        }
      }
      return { ok: true, opened: true };
    }
    if (downloadsWindow && !downloadsWindow.isDestroyed()) {
      await dialog.showMessageBox(downloadsWindow, {
        type: "info", title: "Refresh address", noLink: true, buttons: ["OK"],
        message: `Open the page you got “${item.fileName}” from.`,
        detail: "Squelch is ready for the new link. Start the download again from that page within 5 minutes and it will carry on from where it stopped."
      });
    }
    return { ok: true, opened: false };
  });
  ipcMain.handle("fox:downloads:add-many", (event, { urls, held = false, partition = null, referrer = "" } = {}) => {
    if (!fromDownloads(event) || !Array.isArray(urls)) return 0;
    const allowedPartition = partition === null || (typeof partition === "string" && partition.startsWith("persist:fox-ws-")) ? partition : null;
    return urls.slice(0, 1000).filter(url => downloadManager.add({ url, held: held === true, partition: allowedPartition, referrer: String(referrer).slice(0, 2048) })).length;
  });
  ipcMain.handle("fox:downloads:bulk", (event, action) => {
    if (!fromDownloads(event)) return false;
    if (action === "pause-all") downloadManager.pauseAll();
    else if (action === "resume-all") downloadManager.resumeAll();
    else if (action === "start-queue") downloadManager.startQueue();
    else if (action === "clear-finished") downloadManager.clearFinished();
    else return false;
    return true;
  });
  ipcMain.handle("fox:downloads:configure", (event, changes = {}) => (fromDownloads(event) ? saveDownloadSettings(changes) : null));
  ipcMain.handle("fox:downloads:after-all", (event, action) => {
    if (!fromDownloads(event) || !AFTER_ACTIONS.includes(action)) return false;
    afterAllAction = action;
    publishDownloads();
    return true;
  });
  ipcMain.handle("fox:downloads:choose-folder", async event => {
    if (!fromDownloads(event)) return null;
    const result = await dialog.showOpenDialog(downloadsWindow, { properties: ["openDirectory", "createDirectory"] });
    return result.canceled ? null : result.filePaths[0];
  });
  ipcMain.handle("fox:downloads:copy-link", (event, id) => {
    const item = fromUiOrDownloads(event) && downloadManager.list().find(entry => entry.id === id);
    if (item) clipboard.writeText(item.url);
    return Boolean(item);
  });
  ipcMain.handle("fox:media:list", (event, tabId) => {
    if (!fromUi(event)) return [];
    const view = tabManager.getTabViews().find(item => item.id === tabId)?.view;
    return view ? mediaLog.list(view.webContents.id) : [];
  });
  ipcMain.handle("fox:media:download", (event, { tabId, url } = {}) => (fromUi(event) ? downloadMedia(tabId, url) : null));
  ipcMain.handle("fox:links:collect", (event, tabId) => (fromUi(event) ? collectLinks(tabId) : false));
  ipcMain.handle("fox:downloads:act", (event, { id, action } = {}) =>
    fromUiOrDownloads(event) && ["cancel", "pause", "resume", "retry", "remove"].includes(action) && downloadManager.act(id, action));
  ipcMain.handle("fox:downloads:open", (event, id) => (fromUiOrDownloads(event) ? openDownload(id) : { ok: false }));
  ipcMain.handle("fox:downloads:show", (event, id) => {
    const path = fromUiOrDownloads(event) ? downloadManager.savePathFor(id) : null;
    if (path) shell.showItemInFolder(path);
    return Boolean(path);
  });
  ipcMain.handle("fox:downloads:clear", event => {
    if (fromUiOrDownloads(event)) downloadManager.clearFinished();
    return true;
  });
  ipcMain.handle("fox:downloads:folder", event => (fromUiOrDownloads(event) ? shell.openPath(app.getPath("downloads")).then(error => !error) : false));
  ipcMain.handle("fox:open-bookmark", async (event, url) => {
    if (event.sender !== fox.uiView.webContents || typeof url !== "string") return false;
    const parsed = normalizeNavigationUrl(url);
    if (!parsed || parsed.href !== url) return false;
    return tabManager.navigate(tabManager.getState().activeTabId, parsed.href);
  });
  ipcMain.handle("fox:open-settings", (event, section) => fromUi(event) && openSettingsWindow(typeof section === "string" && /^[a-z-]{1,30}$/u.test(section) ? section : undefined));
  ipcMain.handle("fox:settings:forget-permission", async (event, { origin, key } = {}) => {
    if (event.sender !== settingsWindow?.webContents) return { ok: false };
    return { ok: permissionManager.forget(origin, key) };
  });
  ipcMain.handle("fox:settings:update-blocklists", async event => {
    if (event.sender !== settingsWindow?.webContents) return { ok: false };
    return { ok: await loadContentBlocker({ update: true }) };
  });
  ipcMain.handle("fox:settings:unblock-site", async (event, site) => {
    if (event.sender !== settingsWindow?.webContents || typeof site !== "string") return { ok: false };
    await settingsStore.update("blockerAllowlist", saved => (saved ?? []).filter(item => item !== site));
    await refreshBlockerSettings();
    await publishBrowserState();
    return { ok: true };
  });
  ipcMain.handle("fox:settings:allow-popups-remove", async (event, site) => {
    if (event.sender !== settingsWindow?.webContents || typeof site !== "string") return { ok: false };
    const { popupAllowlist } = await settingsStore.update("popupAllowlist", saved => (saved ?? []).filter(item => item !== site));
    cachedPageToolsSettings = { ...cachedPageToolsSettings, popupAllowlist: [...popupAllowlist] };
    await refreshBlockerSettings();
    await publishBrowserState();
    return { ok: true };
  });
  ipcMain.handle("fox:settings:set-sponsor-categories", async (event, categories) => {
    if (event.sender !== settingsWindow?.webContents || !Array.isArray(categories)) return { ok: false };
    await settingsStore.patch({ sponsorCategories: categories.filter(name => Object.hasOwn(SPONSOR_CATEGORIES, name)) });
    sponsorCache.clear();
    return { ok: true };
  });
  ipcMain.handle("fox:settings:set-youtube-quality", async (event, quality) => {
    if (event.sender !== settingsWindow?.webContents || !validYouTubeQuality(quality)) return { ok: false };
    await settingsStore.patch({ youtubeQuality: quality });
    return { ok: true };
  });
  ipcMain.handle("fox:settings:set-youtube-speed", async (event, speed) => {
    if (event.sender !== settingsWindow?.webContents || !YOUTUBE_SPEEDS.includes(speed)) return { ok: false };
    await settingsStore.patch({ youtubeSpeed: speed });
    return { ok: true };
  });
  ipcMain.handle("fox:settings:set-default-zoom", async (event, zoom) => {
    if (event.sender !== settingsWindow?.webContents || !ZOOM_LEVELS.includes(zoom)) return { ok: false };
    await setDefaultZoom(zoom);
    return { ok: true };
  });
  ipcMain.handle("fox:settings:restart", event => {
    if (event.sender !== settingsWindow?.webContents) return false;
    app.relaunch();
    app.quit();
    return true;
  });
  ipcMain.handle("fox:settings:set-sleep-minutes", async (event, minutes) => {
    if (event.sender !== settingsWindow?.webContents || !SLEEP_AFTER_MINUTES.includes(minutes)) return { ok: false };
    await settingsStore.patch({ memorySaverMinutes: minutes });
    return { ok: true };
  });
  ipcMain.handle("fox:settings:wake-site", async (event, site) => {
    if (event.sender !== settingsWindow?.webContents || typeof site !== "string") return { ok: false };
    await settingsStore.update("neverSleepSites", saved => (saved ?? []).filter(item => item !== site));
    return { ok: true };
  });
  ipcMain.handle("fox:settings:remove-cert-exception", async (event, host) => {
    if (event.sender !== settingsWindow?.webContents || typeof host !== "string") return { ok: false };
    await settingsStore.update("certExceptions", saved => (saved ?? []).filter(item => item.host !== host));
    return { ok: true };
  });
  ipcMain.handle("fox:settings:clear-history", async event => {
    if (event.sender !== settingsWindow?.webContents) return { ok: false };
    await forgetEverywhere({ from: -Infinity });
    return { ok: true };
  });
  ipcMain.handle("fox:settings:set-ui-pref", (event, { name, value } = {}) =>
    event.sender === settingsWindow?.webContents ? setUiPref(name, value) : { ok: false });
  ipcMain.handle("fox:settings:get-state", async event => {
    if (event.sender !== settingsWindow?.webContents) return null;
    // The page now holds this state, so the next push must compare against it, not an older one.
    const state = await settingsState();
    lastSettingsPush = JSON.stringify(state);
    return state;
  });
  const loginSetting = (channel, run) => ipcMain.handle(channel, async (event, input) => {
    if (event.sender !== settingsWindow?.webContents) return { ok: false, error: "Not permitted." };
    try {
      return { ok: true, ...((await run(input ?? {})) ?? {}) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ctx.loginSetting = loginSetting;
  loginSetting("fox:settings:reddit-filters-get", async () => ({ redditFilters: cleanRedditFilters((await settingsStore.load()).redditFilters) }));
  loginSetting("fox:settings:reddit-filters", async input => {
    const redditFilters = cleanRedditFilters(input);
    await settingsStore.patch({ redditFilters });
    cachedPageToolsSettings = { ...cachedPageToolsSettings, redditFilters };
    return { redditFilters };
  });
  registerAppearance();
  registerStartPage();
  registerCommandFilms();
  registerWelcome();
  registerDefaultBrowser();
  registerTranslation();
  registerPasswords();
  loginSetting("fox:settings:secure-dns", async ({ mode, custom }) => {
    if (!SECURE_DNS.some(item => item.id === mode)) throw new Error("Choose a DNS option.");
    if (mode === "custom" && !/^https:\/\/[^\s]+$/u.test(String(custom ?? ""))) throw new Error("Enter the provider's DNS-over-HTTPS address, starting with https://");
    await settingsStore.patch({ secureDns: { mode, custom: mode === "custom" ? String(custom) : "" } });
    await applyPrivacySettings();
    await publishBrowserState();
  });
  loginSetting("fox:settings:remove-http-exception", async ({ host }) => {
    await settingsStore.update("httpExceptions", saved => (saved ?? []).filter(item => item !== host));
    await applyPrivacySettings();
    await publishBrowserState();
  });
  loginSetting("fox:settings:search", async changes => {
    await settingsStore.update("search", saved => {
      const current = saved ?? {};
      const next = {
        engine: SEARCH_ENGINES.some(item => item.id === changes.engine) ? changes.engine : current.engine ?? SEARCH_ENGINES[0].id,
        keywords: changes.resetKeywords ? [...DEFAULT_KEYWORDS] : Array.isArray(changes.keywords) ? cleanKeywords(changes.keywords) : searchPrefs({ search: saved }).keywords
      };
      if (Array.isArray(changes.keywords) && next.keywords.length !== changes.keywords.length) throw new Error("A keyword needs a unique short word, a name, and an address with %s where the search words go.");
      return next;
    });
    await publishBrowserState();
    newTabUrl = await newTabPageUrl();
  });
  registerBackup();
  registerUpdates();
  loginSetting("fox:settings:report-problem", () => {
    ctx.tabManager.createTab(problemReportUrl({ version: app.getVersion(), windows: process.getSystemVersion() }));
    return {};
  });
  loginSetting("fox:settings:support", () => {
    ctx.tabManager.createTab(SUPPORT_PAGE);
    return {};
  });
  registerExtensions();
  registerCodingTools();
  registerVideoDownloader();
  registerFactCheck();
  registerSync();
}

// "Let coding tools control Squelch" (Settings > Developer) is a startup switch too.
startRemoteDebugging();
// Dark mode for every site (the built-in equivalent of Dark Reader) is a Chromium startup
// switch, so it's read from settings before the app is ready and needs a restart to change.
try {
  const saved = JSON.parse(readFileSync(join(app.getPath("userData"), "settings.json"), "utf8"));
  if (saved?.ui?.forceDark === true) {
    // The renderer setting behind Chrome's "Auto Dark Mode"; the WebContentsForceDark feature
    // flag has no effect in Electron. Pages that already support dark mode are left alone.
    app.commandLine.appendSwitch("blink-settings", "forceDarkModeEnabled=true");
    forceDarkActive = true;
  }
} catch {
  // No settings yet.
}
// Everything each tab's page does (navigation, menus, errors, sound, passwords...). Handlers first
// switch shared code to the tab's window.
function wireTabView(view, win) {
  const contents = view.webContents;
  const { on, once } = contents;
  contents.on = (event, listener) => on.call(contents, event, (...args) => {
    useWindow(win);
    return listener(...args);
  });
  contents.once = (event, listener) => once.call(contents, event, (...args) => {
    useWindow(win);
    return listener(...args);
  });
  try {
    wireTabEvents(view, win);
  } finally {
    delete contents.on;
    delete contents.once;
  }
}

// Esc pressed twice within 400 ms silences every tab in the window. Whether anything is open that
// the Esc belongs to (a popup, the command bar, the find bar) is known to the browser UI, so the UI
// is asked and decides; see the silence request handler in ui/app.mjs.
function watchForDoubleEscape(win, input, consumed) {
  if (!win.escTap.press(input, { consumed, now: Date.now() })) return;
  if (!win.fox.uiView.webContents.isDestroyed()) win.fox.uiView.webContents.send("fox:silence-request");
}

function wireTabEvents(view, win) {
  wireFilmTab(view);
  // Every frame hears that something plays, and looks for players inside shadow roots (preload-page-tools.cjs).
  view.webContents.on("media-started-playing", () => {
    for (const frame of view.webContents.mainFrame.framesInSubtree) {
      try { frame.send("fox:media:started"); } catch { /* the frame has just gone */ }
    }
  });
  // A page's own fullscreen (YouTube's button, any video's) covers the whole window, not just the
  // page area under the toolbar. Electron already makes the window itself fullscreen.
  let pageFullscreen = false;
  view.webContents.on("enter-html-full-screen", () => {
    pageFullscreen = true;
    win.fox.setPageFullscreen(view);
  });
  view.webContents.on("leave-html-full-screen", () => {
    pageFullscreen = false;
    win.fox.setPageFullscreen(null);
  });
  view.webContents.on("before-input-event", (event, input) => {
    // Esc leaves film mode (features/film-mode.mjs).
    if (filmEscape(view.webContents, input)) { event.preventDefault(); win.escTap.reset(); return; }
    // Esc leaves a page's fullscreen, as in Chrome (the page itself is told, so its player updates).
    if (pageFullscreen && input.type === "keyDown" && input.key === "Escape") {
      event.preventDefault();
      win.escTap.reset();
      void view.webContents.executeJavaScript("document.fullscreenElement && document.exitFullscreen()", true).catch(() => {});
      return;
    }
    const handled = win.shortcuts(input, { fromPage: true });
    if (handled) event.preventDefault();
    watchForDoubleEscape(win, input, handled);
  });
  view.webContents.on("context-menu", (_event, params) => showContextMenu(view.webContents, params, { page: true }));
  // Forced redirects to ad networks and tab-unders are judged for every tab, not only after a click.
  watchTabNavigations(view.webContents);
  const contentsId = view.webContents.id;
  view.webContents.on("did-finish-load", () => { void checkReaderable(view.webContents); });
  view.webContents.on("did-navigate", (_event, url) => { void pageStyles.navigated(view.webContents, url).catch(() => {}); });
  view.webContents.on("did-navigate", (_event, url, httpResponseCode) => {
    if (isMissingStatus(httpResponseCode) && cachedPageToolsSettings.prefs.waybackOffer !== false) offerArchivedCopy(view.webContents, url);
  });
  view.webContents.on("dom-ready", () => { void runPageScripts(view.webContents); });
  view.webContents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
    // YouTube changes videos without reloading the page.
    if (isMainFrame && isYouTube(url)) void settingsStore.load().then(settings => applySponsorBlock(view.webContents, url, settings));
  });
  view.webContents.on("did-start-navigation", (_event, url, isInPlace, isMainFrame) => {
    // An in-page address change (a single-page app switching views) keeps the same page, so its
    // open permission prompt and visit grants stay.
    if (isMainFrame && !isInPlace) permissionManager.navigateFor(contentsId, url);
    if (isMainFrame && !isInPlace) {
      readableContents.delete(contentsId);
      beginShieldPage(contentsId);
      scheduleStatePublish();
    }
  });
  view.webContents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
    if (isMainFrame && !IGNORED_CODES.has(code) && /^https?:/u.test(url) && !isOpeningPdf(view.webContents, url) && !isFocusNavigation(view.webContents, url)) showErrorPage(view.webContents, code, url);
  });
  let newTabLostAt = -Infinity;
  view.webContents.on("render-process-gone", (_event, details) => {
    unresponsiveContents.delete(contentsId);
    const id = tabManager.getTabIdForWebContents(view.webContents);
    const url = tabManager.getState().tabs.find(tab => tab.id === id)?.url;
    if (details.reason === "clean-exit" || details.reason === "killed") return;
    if (url) showErrorPage(view.webContents, 1, url);
    // A new tab has no address to show an error for. Its page comes back by itself, but not over and over.
    else if (id && Date.now() - newTabLostAt > 10_000) {
      newTabLostAt = Date.now();
      setImmediate(() => { if (!view.webContents.isDestroyed()) tabManager.reopenNewTab(id); });
    }
  });
  view.webContents.on("unresponsive", () => {
    unresponsiveContents.add(contentsId);
    scheduleStatePublish();
  });
  view.webContents.on("responsive", () => {
    if (unresponsiveContents.delete(contentsId)) scheduleStatePublish();
  });
  // In split view, clicking into a side makes that tab the active one.
  view.webContents.on("focus", () => {
    const id = tabManager.getTabIdForWebContents(view.webContents);
    if (split && id && id !== tabManager.getState().activeTabId && (split.left === id || split.right === id)) tabManager.activateTab(id);
  });
  view.webContents.once("destroyed", () => { permissionManager.cancelFor(contentsId); resetShieldPage(contentsId); unresponsiveContents.delete(contentsId); });
  view.webContents.on("did-navigate", (_event, url) => {
    // Also covers a navigation redirected to a different origin.
    permissionManager.navigateFor(contentsId, url);
    // A reload (or any new page) starts fresh, so a hang mark from the old page goes.
    if (unresponsiveContents.delete(contentsId)) scheduleStatePublish();
    const tabId = tabManager.getTabIdForWebContents(view.webContents);
    if (tabId) {
      pausedByFox.delete(tabId);
      void applySiteMute(tabId, url);
    }
    translationTokens.delete(contentsId);
    pageLanguages.delete(contentsId);
    if (httpsUpgrades.get(contentsId)?.https !== url) httpsUpgrades.delete(contentsId);
    if (tabId) translationStates.delete(tabId);
    loginPages.delete(contentsId);
    if (loginAttempts.has(contentsId)) void offerLoginSave(contentsId);
  });
  view.webContents.once("destroyed", () => {
    for (const map of [loginPages, loginAttempts, loginUsernames, generatedPasswords]) map.delete(contentsId);
  });
  view.webContents.on("did-navigate", (_event, url) => {
    if (!isPrivatePage(view.webContents)) historyStore.record(url, view.webContents.getTitle());
  });
  view.webContents.on("page-title-updated", (_event, title) => {
    // A private tab must not touch history, not even the title of a page you also visited normally.
    if (!isPrivatePage(view.webContents)) historyStore.setTitle(view.webContents.getURL(), title);
  });
  view.webContents.on("found-in-page", (_event, result) => {
    if (tabManager.getActiveView() !== view || !fox?.uiView) return;
    fox.uiView.webContents.send("fox:find-result", { active: result.activeMatchOrdinal ?? 0, total: result.matches ?? 0 });
  });
}

// ctx-bindings:start
Object.defineProperties(ctx, {
  applyPrivacySettings: { get: () => applyPrivacySettings, configurable: true },
  openWelcomeWindow: { get: () => openWelcomeWindow, configurable: true },
  applyAccentTo: { get: () => applyAccentTo, configurable: true },
  splitForWindow: { get: () => win => win === currentWindow ? split : win.split, configurable: true },
  popupSettings: { get: () => () => cachedPageToolsSettings, configurable: true },
  partitionFor: { get: () => partitionFor, configurable: true },
  popupMatchers: { get: () => popupMatchers, configurable: true },
  popupAdHost: { get: () => url => Boolean(contentBlocker?.isAdUrl(url)), configurable: true },
  redirectAdHost: { get: () => url => Boolean(contentBlocker?.isAdUrl(url, { trackers: false })), configurable: true },
  allowPopupsOn: { get: () => allowPopupsOn, configurable: true },
  peekEnabled: { get: () => cachedPageToolsSettings.prefs.peek !== false, configurable: true },
  startSplit: { get: () => startSplit, configurable: true },
  APP_NAME: { get: () => APP_NAME, configurable: true },
  browserWindows: { get: () => browserWindows, configurable: true },
  currentWindow: { get: () => currentWindow, configurable: true },
  useWindow: { get: () => useWindow, configurable: true },
  windowOfTab: { get: () => ownerOfTab, configurable: true },
  tabIdOfContents: {
    get: () => contents => {
      for (const win of browserWindows) {
        const id = win.tabManager?.getTabIdForWebContents(contents);
        if (id) return id;
      }
      return null;
    },
    configurable: true
  },
  createBrowserWindow: { get: () => createBrowserWindow, configurable: true },
  newBrowserWindow: { get: () => newBrowserWindow, configurable: true },
  watchProgress: { get: () => watchProgress, configurable: true },
  recentlyClosed: { get: () => recentlyClosed, configurable: true },
  updateJumpList: { get: () => updateJumpList, configurable: true },
  updateSummary: { get: () => updateSummary, configurable: true },
  applySyncedSettings: { get: () => applySyncedSettings, configurable: true },
  refreshLoginIndex: { get: () => refreshLoginIndex, configurable: true },
  quitHeld: { get: () => quitHeld, configurable: true },
  isPrivateTab: { get: () => isPrivateTab, configurable: true },
  isPrivatePage: { get: () => isPrivatePage, configurable: true },
  extractArticle: { get: () => extractArticle, configurable: true },
  otherDeviceTabsMenu: { get: () => otherDeviceTabsMenu, configurable: true },
  readingListMenu: { get: () => readingListMenu, configurable: true },
  ICON_PATH: { get: () => ICON_PATH, configurable: true },
  cachedWorkspaces: { get: () => cachedWorkspaces, set: value => { cachedWorkspaces = value; }, configurable: true },
  credentialStore: { get: () => credentialStore, set: value => { credentialStore = value; }, configurable: true },
  downloadManager: { get: () => downloadManager, set: value => { downloadManager = value; }, configurable: true },
  downloadsWindow: { get: () => downloadsWindow, set: value => { downloadsWindow = value; }, configurable: true },
  fox: { get: () => fox, set: value => { fox = value; }, configurable: true },
  here: { get: () => here, configurable: true },
  historyStore: { get: () => historyStore, set: value => { historyStore = value; }, configurable: true },
  startPageUrl: { get: () => START_PAGE, configurable: true },
  ownNewTabPage: { get: () => ownNewTabPage, configurable: true },
  newTabPageFor: { get: () => newTabPageFor, configurable: true },
  newTabPageUrl: { get: () => newTabPageUrl, configurable: true },
  newTabUrl: { get: () => newTabUrl, set: value => { newTabUrl = value; }, configurable: true },
  openSettingsWindow: { get: () => openSettingsWindow, configurable: true },
  permissionManager: { get: () => permissionManager, set: value => { permissionManager = value; }, configurable: true },
  pictureInPicture: { get: () => pictureInPicture, configurable: true },
  publishBrowserState: { get: () => publishBrowserState, configurable: true },
  refreshBlockerSettings: { get: () => refreshBlockerSettings, configurable: true },
  defaultZoom: { get: () => defaultZoom, set: value => { defaultZoom = ZOOM_LEVELS.includes(value) ? value : 1; }, configurable: true },
  restoreSessionPref: { get: () => restoreSessionPref, set: value => { restoreSessionPref = value; }, configurable: true },
  runCommand: { get: () => runCommand, configurable: true },
  searchSettings: { get: () => searchSettings, set: value => { searchSettings = value; }, configurable: true },
  setUiPref: { get: () => setUiPref, configurable: true },
  settingsStore: { get: () => settingsStore, set: value => { settingsStore = value; }, configurable: true },
  settingsWindow: { get: () => settingsWindow, set: value => { settingsWindow = value; }, configurable: true },
  tabManager: { get: () => tabManager, set: value => { tabManager = value; }, configurable: true },
  toast: { get: () => toast, configurable: true },
  translationService: { get: () => translationService, set: value => { translationService = value; }, configurable: true },
  uiPrefs: { get: () => uiPrefs, configurable: true },
  workspacesOf: { get: () => workspacesOf, configurable: true },
});
// ctx-bindings:end

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock || quitOnly) return;
  const profileDir = app.getPath("userData");
  const showWelcome = shouldShowWelcome(Object.fromEntries(["settings", "bookmarks", "history", "session"].map(name => [name, existsSync(join(profileDir, `${name}.json`))])));
  settingsStore = createSettingsStore({ filePath: join(app.getPath("userData"), "settings.json"), safeStorage });
  // A private copy: the store's snapshot is frozen and some caches are adjusted in place.
  settingsStore.subscribe(next => refreshSettingsCaches(structuredClone(next)));
  if (showWelcome) await settingsStore.patch({ welcomeShown: true });
  sessionStore = createSessionStore({ filePath: join(app.getPath("userData"), "session.json") });
  recentlyClosed = createRecentlyClosed({ filePath: join(app.getPath("userData"), "recently-closed.json") });
  watchProgress = createWatchProgress({ filePath: join(app.getPath("userData"), "watch-progress.json") });
  startTabArchive(join(app.getPath("userData"), "archived-tabs.json"));
  refreshSettingsCaches(await settingsStore.load());
  await applyPrivacySettings();
  startShield(app.getPath("userData"));
  historyStore = createHistoryStore({ filePath: join(app.getPath("userData"), "history.json"), isSearchPage: url => isSearchPage(url, searchSettings) });
  cachedDownloadSettings = normalizeDownloadSettings((await settingsStore.load()).downloads);
  downloadManager = createDownloadManager({
    downloadsDir: app.getPath("downloads"),
    exists: existsSync,
    stateFile: join(app.getPath("userData"), "downloads.json"),
    fetchFor: (partition, referrer, via = null) => {
      const target = partition ? session.fromPartition(partition) : session.defaultSession;
      // The tab's own session, so downloads that need a login or cookies work.
      const direct = (url, options = {}) => target.fetch(url, { ...options, credentials: "include", ...(referrer ? { referrer } : {}) });
      if (!via) return direct;
      // Media a player played downloads through the player's own frame while it is still open
      // (see frame-fetch.mjs); otherwise directly.
      return frameFetcher({
        getFrame: () => {
          const frame = webFrameMain.fromId(via.processId, via.routingId);
          return frame && !frame.detached ? frame : null;
        },
        fallback: direct
      });
    },
    options: cachedDownloadSettings,
    onChange: publishDownloads,
    onDone: item => {
      if (item.state === "completed") toast(`Downloaded ${item.fileName}`);
    },
    onNotice: message => toast(message),
    onQueueFinished: () => { void afterDownloadsFinish(); }
  });
  downloadManager.load();
  const savedSettings = await settingsStore.load();
  refreshBoosts(savedSettings);
  permissionManager = createPermissionManager({
    decisions: savedSettings.sitePermissions && typeof savedSettings.sitePermissions === "object" ? savedSettings.sitePermissions : {},
    saveDecisions: sitePermissions => {
      void settingsStore.patch({ sitePermissions }).then(publishBrowserState);
    },
    quietNotifications: quietFocusNotifications,
    onChange: publishPermissions
  });
  filterListStore = createFilterListStore({ directory: join(app.getPath("userData"), "filter-lists"), bundled: join(here, "filter-lists"), fetchImpl: (url, options) => net.fetch(url, options) });
  cookieListStore = createFilterListStore({ directory: join(app.getPath("userData"), "filter-lists"), bundled: join(here, "filter-lists"), lists: COOKIE_LISTS, fetchImpl: (url, options) => net.fetch(url, options) });
  annoyanceListStore = createFilterListStore({ directory: join(app.getPath("userData"), "filter-lists"), bundled: join(here, "filter-lists"), lists: ANNOYANCE_LISTS, fetchImpl: (url, options) => net.fetch(url, options) });
  setupSession(session.defaultSession);
  void loadContentBlocker().catch(() => {}).then(() => blockerLoader.keepFresh());
  {
    applySpelling(uiPrefs(await settingsStore.load()).checkSpelling);
  }
  credentialStore = createCredentialStore({ filePath: join(app.getPath("userData"), "credentials.json"), safeStorage });
  await refreshLoginIndex().catch(() => {});
  translationService = createTranslationService({
    cacheDir: join(app.getPath("userData"), "translation"), fetchImpl: (url, options) => net.fetch(url, options), onDownload: noteDownload
  });
  tabManager = tabRouter;
  routeIpcToSenderWindow();
  await applyAppearance();
  nativeTheme.on("updated", paintWindows);
  // GPU and utility process crashes otherwise leave no trace in the log.
  app.on("child-process-gone", (_event, details) => {
    console.error("[squelch] child process gone:", details?.type, details?.reason, details?.exitCode, details?.name ?? "");
  });
  // Squelch's own pages (UI, managers, new tab, error pages) get the chosen accent as they load.
  app.on("web-contents-created", (_event, contents) => {
    contents.on("did-finish-load", () => { void applyAccentTo(contents); });
  });
  newTabUrl = await newTabPageUrl();
  await startExtensions().catch(error => console.error("Extensions couldn't start:", error));
  await startFocusService(app.getPath("userData"));
  await createBrowserWindow();
  registerIpc();
  await startSync().catch(error => console.error("Sync couldn't start:", error));
  await loadFactCheckState().catch(() => {});
  void readyWidevine();
  void startUpdates().catch(() => {});
  setInterval(() => { void sleepIdleTabs().catch(() => {}); }, 60_000);
  setInterval(() => { void tidyTabs().catch(() => {}); }, 60_000);
  setInterval(checkSchedule, 20_000);
  if (anyBrowserWindowFocused()) clipboardPoll.start();
  const saved = restoreSessionPref ? sessionStore.load() : { tabs: [] };
  const firstWindow = currentWindow;
  restoreTabs(saved);
  for (const extra of saved.extraWindows ?? []) {
    await createBrowserWindow();
    restoreTabs(extra);
  }
  useWindow(firstWindow);
  if (saved.recovered) toastWhenLoaded("Recovered your tabs from the last good save");
  // A damaged settings or passwords file was set aside at startup; say so once.
  for (const notice of [settingsStore.takeRecovery(), credentialStore.takeRecovery()]) if (notice) toastWhenLoaded(notice.message);
  firstWindow.fox.window.focus();
  // Squelch opens ready for typing on a new tab: the address bar keeps the keyboard even after the
  // page loads. A restored web page keeps the keyboard itself, like Chrome, so its address isn't
  // shown selected (highlighted) in the address bar.
  const launchState = firstWindow.tabManager.getState();
  const openedOnPage = Boolean(launchState.tabs.find(tab => tab.id === launchState.activeTabId)?.url);
  if (!openedOnPage) focusAddressBar(firstWindow);
  else firstWindow.tabManager.getTabViews().find(view => view.id === launchState.activeTabId)?.view?.webContents?.focus();
  for (const view of openedOnPage ? [] : firstWindow.tabManager.getTabViews()) {
    if (view.id !== firstWindow.tabManager.getState().activeTabId) continue;
    const contents = view.view?.webContents;
    // Only the page still loading at launch; a page already loaded must not hand this on to
    // whatever site is opened next.
    if (contents && !contents.isDestroyed() && contents.isLoading()) holdAddressFocus(firstWindow, view.id, contents, { skipFirstNavigation: true });
  }
  if (showWelcome) openWelcomeWindow();
  // Links or files given on the command line open after the previous session is back.
  startupDone = true;
  queueLaunch(process.argv);
  openQueuedTargets();
  if (process.platform === "win32" && app.isPackaged) {
    try { stampShortcuts({ shell, exe: process.execPath, paths: shortcutCandidates() }); } catch { /* shortcuts are optional */ }
  }
  void updateJumpList();
  app.on("activate", () => { if (BaseWindow.getAllWindows().length === 0) app.quit(); });
}).catch(error => createStartupFailureHandler({ dialog, shell, app, profileDir: app.getPath("userData") })(error));

function openQueuedTargets() {
  let targets = queuedOpenTargets.splice(0);
  const { private: wantsPrivate, fresh } = queuedWindow;
  queuedWindow.private = queuedWindow.fresh = false;
  const page = queuedWindow.page;
  queuedWindow.page = null;
  if (page === "downloads") openDownloadsWindow();
  else if (page === "history") openHistoryWindow();
  if (wantsPrivate) {
    // Web addresses open in the private window; a local file still opens in a normal window.
    const web = targets.filter(item => item.kind === "web");
    targets = targets.filter(item => item.kind !== "web");
    void (async () => {
      if (!web.length) await openPrivate();
      for (const item of web) await openPrivate(item.url);
    })();
  }
  if (fresh && !targets.length) {
    void newBrowserWindow();
    return;
  }
  if (!targets.length) return;
  const open = win => {
    useWindow(win);
    for (const item of targets) {
      const id = win.tabManager.createTab(item.kind === "web" ? item.url : undefined);
      // Tabs only navigate to web addresses, so a local file loads straight into its new tab.
      if (item.kind === "file") {
        const contents = win.tabManager.getTabViews().find(view => view.id === id)?.view?.webContents;
        void contents?.loadURL(item.url).catch(() => {});
      }
    }
    const window = win.fox.window;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  const target = fresh ? null : [currentWindow, ...browserWindows].find(win => win && !win.closed && !win.isPrivate);
  if (target) open(target);
  else void createBrowserWindow().then(() => open(currentWindow));
}

app.on("second-instance", (_event, argv, workingDirectory) => {
  // A clean quit goes through the normal path (before-quit saves the session, sync holds will-quit).
  if (wantsQuit(argv)) { app.quit(); return; }
  queueLaunch(argv, workingDirectory);
  if (startupDone) openQueuedTargets();
});

app.on("certificate-error", (event, contents, url, _error, certificate, callback, isMainFrame) => {
  let host = "";
  try { host = new URL(url).host; } catch { /* not a URL */ }
  const allowed = (cachedCertExceptions ?? []).some(item => item.host === host && item.fingerprint === certificate.fingerprint);
  if (allowed) {
    event.preventDefault();
    callback(true);
    return;
  }
  if (isMainFrame) {
    const key = `${contents.id}|${url}`;
    certificateFailures.set(key, {
      fingerprint: certificate.fingerprint, subject: certificate.subjectName, issuer: certificate.issuerName
    });
    setTimeout(() => certificateFailures.delete(key), 60_000);
  }
  callback(false);
});

app.on("before-quit", () => {
  quitting = true;
  stopVideoDownloads();
  saveSession();
  translationService?.dispose();
  downloadManager?.flush();
  sessionStore?.flush();
  historyStore?.flush();
  watchProgress?.flush();
  flushShield();
});
app.on("window-all-closed", () => app.quit());
