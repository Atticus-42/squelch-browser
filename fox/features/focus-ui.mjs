import { ipcMain, Menu, Notification } from "electron";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ctx } from "../app-context.mjs";
import { createSwitchedInterval } from "../idle-timer.mjs";
import { startPageFor } from "./start-page.mjs";
import { createFocusTimer, focusPreferences, focusSite, FOCUS_DURATIONS } from "../focus.mjs";

let timer;
let preferences = focusPreferences();
let completion = null;
let notification;
const holds = new Map();
const watchedContents = new WeakSet();
const pageUrl = () => pathToFileURL(join(ctx.here, "ui", "focus.html")).href;
const sendState = () => {
  void ctx.publishBrowserState?.();
};

export function focusState() {
  return { ...timer?.view(), ...preferences, completion };
}
export function quietFocusNotifications() {
  const state = timer?.view();
  return Boolean(preferences.quietNotifications && state?.running && state.kind === "focus");
}
export const isFocusNavigation = (contents, url) => holds.get(contents.id)?.url === url;

function completed(result) {
  completion = { ...result, id: randomUUID() };
  sendState();
  if (!Notification.isSupported()) return;
  const body = result.kind === "break" ? "Your break is over. Ready for another session?"
    : `Focus session done: ${result.minutes} min, ${result.held} distractions held off`;
  notification?.close();
  const notice = new Notification({
    title: result.kind === "break" ? "Break complete" : "Focus session done", body, silent: true, icon: ctx.ICON_PATH,
    actions: [{ type: "button", text: "Take a 5 min break" }, { type: "button", text: "Start another" }]
  });
  notification = notice;
  notice.on("action", (details, index) => {
    if (completion?.id !== finishedId) return;
    const action = details?.actionIndex ?? index;
    if (action === 0) focusCommand("focus-break");
    else if (action === 1) focusCommand("focus-start-" + (result.kind === "focus" ? result.minutes : 25));
  });
  const finishedId = completion.id;
  notification.on("click", () => {
    const win = [...ctx.browserWindows.values()][0];
    win?.fox.window.show();
    win?.fox.window.focus();
    if (win) ctx.useWindow(win);
    if (win) focusMenu();
  });
  notification.on("failed", (_event, error) => console.warn("Focus notification could not be shown:", error));
  notification.show();
}

export async function startFocusService(directory) {
  preferences = focusPreferences((await ctx.settingsStore.load()).focusPreferences);
  mkdirSync(directory, { recursive: true });
  const file = join(directory, "focus.json");
  let saved = {};
  try { saved = JSON.parse(readFileSync(file, "utf8")); } catch (error) {
    if (error.code !== "ENOENT") console.warn("Focus state could not be read:", error.message);
  }
  timer = createFocusTimer({ saved, persist: value => {
    const temporary = `${file}.tmp`;
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
    renameSync(temporary, file);
  }, onComplete: completed });
  syncTicker();
}

// Wall-clock checks also catch sleep and clock changes. No per-second disk writes. The 1 s timer only
// runs while a session is running, and stops itself on the first tick that finds none.
const ticker = createSwitchedInterval(() => {
  try {
    timer.tick();
    enforceFocus();
  } catch (error) { console.warn("Focus timer could not be saved:", error.message); }
  if (!timer?.view().running) ticker.stop();
}, 1000);
function syncTicker() {
  if (timer?.view().running) ticker.start();
  else ticker.stop();
}

function showHold(contents, url, site) {
  const previous = holds.get(contents.id);
  if (previous && contents.getURL() === `${pageUrl()}#${previous.token}` && previous.url === url) return;
  const record = { url, site, token: randomUUID(), private: false };
  for (const win of ctx.browserWindows.values()) {
    if (win.tabManager.getTabIdForWebContents(contents)) record.private = win.isPrivate || win.tabManager.getActiveWorkspace() === "private";
  }
  holds.set(contents.id, record);
  if (!watchedContents.has(contents)) {
    watchedContents.add(contents);
    contents.once("destroyed", () => holds.delete(contents.id));
  }
  setImmediate(() => {
    if (!contents.isDestroyed() && holds.get(contents.id) === record) void contents.loadURL(`${pageUrl()}#${record.token}`).catch(() => {});
  });
}

export function interceptFocus(contents, url) {
  timer?.tick();
  const site = timer?.hold(url, preferences.sites);
  if (!site) {
    holds.delete(contents.id);
    return false;
  }
  showHold(contents, url, site);
  return true;
}

function enforceFocus() {
  if (!timer?.view().running) return;
  for (const win of ctx.browserWindows.values()) {
    for (const { view } of win.tabManager.getTabViews()) {
      const contents = view.webContents;
      if (contents.isDestroyed()) continue;
      const url = contents.getURL();
      const site = timer.blockedSite(url, preferences.sites);
      if (site) {
        contents.stop();
        timer.hold(url, preferences.sites);
        showHold(contents, url, site);
      }
    }
  }
}

export function focusCommand(name) {
  timer?.tick();
  if (name === "focus-menu") { focusMenu(); return true; }
  if (name === "focus-end") { timer.end(); completion = null; notification?.close(); sendState(); return true; }
  const minutes = name === "focus-break" ? 5 : Number(name.replace("focus-start-", ""));
  if (name === "focus-break" || (name.startsWith("focus-start-") && FOCUS_DURATIONS.includes(minutes))) {
    if (timer.start(minutes, name === "focus-break" ? "break" : "focus")) {
      completion = null;
      notification?.close();
      syncTicker();
      ctx.permissionManager?.quietChanged?.();
      enforceFocus();
      sendState();
    }
    return true;
  }
  return false;
}

// Also the "Focus session" part of Squelch's main menu, since the toolbar button only shows while one runs.
export function focusMenuItems() {
  timer.tick();
  const state = timer.view();
  return [
    ...(state.running ? [
      { label: `${state.kind === "break" ? "Break" : "Focus"}: ${state.minutesLeft} min left`, enabled: false },
      { label: state.kind === "break" ? "End break" : "End focus session", click: () => focusCommand("focus-end") }
    ] : [
      ...(completion ? [
        { label: "Take a 5 min break", click: () => focusCommand("focus-break") },
        { label: "Start another", click: () => focusCommand(`focus-start-${completion.kind === "focus" ? completion.minutes : 25}`) },
        { type: "separator" }
      ] : []),
      ...FOCUS_DURATIONS.map(minutes => ({ label: `Start focus session (${minutes} min)`, click: () => focusCommand(`focus-start-${minutes}`) }))
    ]),
    { type: "separator" },
    { label: "Focus settings", click: () => ctx.openSettingsWindow("focus") }
  ];
}

export function focusMenu() {
  Menu.buildFromTemplate(focusMenuItems()).popup({ window: ctx.fox.window });
}

export async function refreshFocusPreferences() {
  preferences = focusPreferences((await ctx.settingsStore.load()).focusPreferences);
  ctx.permissionManager?.quietChanged?.();
  enforceFocus();
}

export function registerFocus() {
  const fromChrome = event => event.senderFrame === event.sender.mainFrame && [...ctx.browserWindows.values()].some(win => win.fox.uiView.webContents === event.sender);
  const fromSettings = event => event.senderFrame === event.sender.mainFrame && event.sender === ctx.settingsWindow?.webContents;
  const heldPage = (event, token) => {
    const record = holds.get(event.sender.id);
    return record && record.token === token && event.senderFrame === event.sender.mainFrame &&
      event.senderFrame?.url === `${pageUrl()}#${token}` ? record : null;
  };
  ipcMain.handle("fox:focus:command", (event, name) => fromChrome(event) && typeof name === "string" && focusCommand(name));
  ipcMain.handle("fox:focus:preferences", async (event, value) => {
    if (!fromSettings(event)) return null;
    if (!Array.isArray(value?.sites) || value.sites.length > 200 || value.sites.some(site => typeof site !== "string" || site.length > 2048)) return { ok: false, error: "Use up to 200 site addresses." };
    if (value.sites.some(site => !focusSite(site))) return { ok: false, error: "Check each site address and try again." };
    const next = focusPreferences(value);
    // A partial save keeps other settings writes from overwriting this preference.
    await ctx.settingsStore.save({ focusPreferences: next });
    preferences = next;
    ctx.permissionManager?.quietChanged?.();
    enforceFocus();
    sendState();
    return { ok: true, focus: focusState() };
  });
  ipcMain.handle("fox:focus:details", (event, token) => {
    const record = heldPage(event, token);
    if (!record) return null;
    timer.tick();
    return { site: record.site, private: record.private, ...timer.view(), canAllow: timer.canAllow(record.site), held: Boolean(timer.blockedSite(record.url, preferences.sites)) };
  });
  ipcMain.handle("fox:focus:allow", (event, token) => {
    const record = heldPage(event, token);
    if (!record || !timer.allow(record.site)) return false;
    holds.delete(event.sender.id);
    void event.sender.loadURL(record.url).catch(() => {});
    sendState();
    return true;
  });
  ipcMain.handle("fox:focus:back", (event, token) => {
    const record = heldPage(event, token);
    if (!record) return false;
    holds.delete(event.sender.id);
    const history = event.sender.navigationHistory;
    const entries = history.getAllEntries();
    let index = history.getActiveIndex() - 1;
    while (index >= 0 && (entries[index].url.startsWith(pageUrl()) || entries[index].url === record.url || timer.blockedSite(entries[index].url, preferences.sites))) index--;
    if (index >= 0) history.goToIndex(index);
    else void startPageFor(event.sender).then(url => event.sender.loadURL(url)).catch(() => {});
    return true;
  });
  ipcMain.handle("fox:focus:continue", (event, token) => {
    const record = heldPage(event, token);
    if (!record || timer.blockedSite(record.url, preferences.sites)) return false;
    holds.delete(event.sender.id);
    void event.sender.loadURL(record.url).catch(() => {});
    return true;
  });
  timer.tick();
}
