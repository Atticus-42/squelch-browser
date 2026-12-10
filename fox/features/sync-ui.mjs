// Sync between PCs through a folder in OneDrive, Google Drive, Dropbox… (see ../sync.mjs).
// Syncs shortly after start, every few minutes, when another PC's file changes, and on quit.
import {
  DEFAULT_SYNC_TYPES, MIN_PASSPHRASE, SYNC_TYPES, acceptSetting, bookmarkKey, cleanDevicePayload, createFolderHeader,
  localItems, mergeType, openDevice, passwordKey, recordsFor, sealDevice, unlockFolder, updateLedger
} from "../sync.mjs";
import { cleanBoosts } from "../boosts.mjs";
import { cleanBookmark } from "../bookmarks.mjs";
import { app, dialog, safeStorage } from "electron";
import { randomUUID } from "node:crypto";
import { existsSync, watch } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";

import { ctx } from "../app-context.mjs";

const SYNC_EVERY_MS = 5 * 60 * 1000;
const FIRST_SYNC_MS = 15 * 1000;
const HEADER = "fox-sync.json";
const DEVICES = "devices";
const LOCAL = 1; // "Changed at the dawn of time": the other PCs' data wins.

let config = null; // { folder, deviceId, deviceName, types, encryptedKey, lastSync, lastError }
let key = null;
let ledger = {};
let otherDevices = []; // [{ deviceId, deviceName, updatedAt, tabs }]
let busy = null;
let watcher = null;
let timers = [];
let quitSynced = false;
let holdingQuit = false;

// True while Squelch waits for the last sync before quitting (the updater waits for it).
export const quitHeld = () => holdingQuit;

const configFile = () => join(app.getPath("userData"), "sync.json");
const ledgerFile = () => join(app.getPath("userData"), "sync-ledger.json");
const now = () => Date.now();

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value));
  await rename(temporary, file);
}

const enabled = () => Boolean(config?.folder && key);
const wants = type => (config?.types ?? []).includes(type);

export function syncStatus() {
  return {
    on: enabled(),
    folder: config?.folder ?? "",
    deviceName: config?.deviceName ?? hostname(),
    types: config?.types ?? [...DEFAULT_SYNC_TYPES],
    lastSync: config?.lastSync ?? null,
    lastError: config?.lastError ?? "",
    syncing: Boolean(busy),
    devices: otherDevices.map(({ deviceName, updatedAt, tabs }) => ({ deviceName, updatedAt, tabs: tabs.length })),
    suggestions: cloudFolders()
  };
}

function publish() {
  const contents = ctx.settingsWindow?.webContents;
  if (contents && !contents.isDestroyed()) contents.send("fox:settings:sync", syncStatus());
}

// Where people's cloud folders usually are on Windows.
export function cloudFolders(env = process.env, exists = existsSync) {
  const home = env.USERPROFILE ?? "";
  const candidates = [
    ["OneDrive", env.OneDrive], ["OneDrive", env.OneDriveConsumer], ["OneDrive", env.OneDriveCommercial],
    ["Google Drive", "G:\\My Drive"], ["Google Drive", home && join(home, "Google Drive")], ["Google Drive", home && join(home, "My Drive")],
    ["Dropbox", home && join(home, "Dropbox")]
  ];
  const seen = new Set();
  return candidates.filter(([, path]) => path && exists(path) && !seen.has(path) && seen.add(path)).map(([name, path]) => {
    const suggested = join(path, "Squelch Sync");
    return { name, path, suggested, existing: exists(join(suggested, HEADER)) };
  });
}

/* Reading this PC's data and applying other PCs' changes. */
async function gather() {
  const settings = await ctx.settingsStore.load();
  return {
    settings,
    bookmarks: settings.bookmarks ?? [],
    passwords: wants("passwords") ? await ctx.credentialStore.exportAll() : [],
    history: wants("history") ? ctx.historyStore.exportEntries() : []
  };
}

async function apply(type, set, remove) {
  if (!set.size && !remove.size) return false;
  if (type === "bookmarks") {
    await ctx.settingsStore.update("bookmarks", saved => {
      const bookmarks = (saved ?? []).filter(bookmark => !remove.has(bookmarkKey(bookmark)));
      for (const [itemKey, value] of set) {
        const index = bookmarks.findIndex(bookmark => bookmarkKey(bookmark) === itemKey);
        if (index >= 0) bookmarks[index] = { ...bookmarks[index], title: String(value.title ?? bookmarks[index].title) };
        else {
          const clean = cleanBookmark({ url: value.url, title: value.title, folder: value.folder });
          if (clean) bookmarks.push(clean);
        }
      }
      return bookmarks;
    });
  } else if (type === "passwords") {
    for (const value of set.values()) {
      if (typeof value?.origin !== "string" || typeof value.password !== "string") continue;
      await ctx.credentialStore.save({ origin: value.origin, username: value.username ?? "", password: value.password, ...(typeof value.totp === "string" ? { totp: value.totp } : {}) }).catch(() => {});
    }
    if (remove.size) {
      for (const login of await ctx.credentialStore.list()) {
        if (remove.has(passwordKey(login))) await ctx.credentialStore.remove(login.id);
      }
    }
    await ctx.refreshLoginIndex?.();
  } else if (type === "history") {
    if (set.size) ctx.historyStore.mergeEntries([...set.values()]);
    if (remove.size) ctx.historyStore.removeUrls([...remove]);
  } else if (type === "settings") {
    const changes = {};
    for (const [name, value] of set) if (acceptSetting(name, value)) changes[name] = name === "boosts" ? cleanBoosts(value) : value;
    if (Object.keys(changes).length) await ctx.settingsStore.patch(changes);
    // A setting another PC removed is removed here too (save() merged, so it could never delete one).
    for (const name of remove) {
      if (!acceptSetting(name, ctx.settingsStore.get()[name] ?? {})) continue;
      await ctx.settingsStore.update(name, saved => (acceptSetting(name, saved ?? {}) ? undefined : saved));
    }
    await ctx.applySyncedSettings?.();
  }
  return true;
}

function openTabs() {
  const tabs = [];
  for (const win of ctx.browserWindows ?? []) {
    if (win.isPrivate || win.closed) continue;
    for (const tab of win.tabManager.getState().tabs) {
      if (/^https?:\/\//u.test(tab.url ?? "") && tab.workspaceId !== "private") tabs.push({ url: tab.url, title: tab.title ?? "" });
    }
  }
  return tabs.slice(0, 200);
}

async function readOtherDevices(devicesFolder) {
  const devices = [];
  let unreadable = 0;
  for (const name of await readdir(devicesFolder).catch(() => [])) {
    if (!name.endsWith(".foxsync") || name === `${config.deviceId}.foxsync`) continue;
    try {
      const payload = cleanDevicePayload(openDevice(key, JSON.parse(await readFile(join(devicesFolder, name), "utf8"))));
      if (payload && payload.deviceId !== config.deviceId) devices.push(payload);
    } catch {
      // A file mid-upload by the cloud client, or from another sync passphrase.
      unreadable++;
    }
  }
  return { devices, unreadable };
}

async function runSync() {
  const devicesFolder = join(config.folder, DEVICES);
  await mkdir(devicesFolder, { recursive: true });
  const { devices, unreadable } = await readOtherDevices(devicesFolder);
  let data = await gather();
  const synced = SYNC_TYPES.filter(type => type !== "tabs" && wants(type));
  for (const type of synced) {
    const first = !ledger[type];
    const current = localItems(type, data[type]);
    const exists = type === "history" ? url => ctx.historyStore.has(url) : () => false;
    // Joining PCs that already sync: on this PC's first sync their data wins any conflict.
    ledger[type] = updateLedger(ledger[type] ?? {}, current, { now: first && devices.length ? () => LOCAL : now, exists });
    const merged = mergeType(type, ledger[type], current, devices.map(device => device.types[type]));
    if (await apply(type, merged.set, merged.remove)) data = await gather();
    ledger[type] = merged.ledger;
  }
  const types = {};
  for (const type of synced) {
    const current = localItems(type, data[type]);
    const exists = type === "history" ? url => ctx.historyStore.has(url) : () => false;
    ledger[type] = updateLedger(ledger[type], current, { now, exists });
    types[type] = recordsFor(ledger[type], current);
  }
  const payload = { deviceId: config.deviceId, deviceName: config.deviceName, updatedAt: now(), types, tabs: wants("tabs") ? openTabs() : [] };
  const own = join(devicesFolder, `${config.deviceId}.foxsync`);
  await writeJson(own, sealDevice(key, payload));
  await writeJson(ledgerFile(), ledger);
  otherDevices = devices.map(({ deviceId, deviceName, updatedAt, tabs }) => ({ deviceId, deviceName, updatedAt, tabs }));
  config.lastSync = now();
  config.lastError = unreadable && !devices.length ? "Other PCs' sync files couldn't be read. Do they use the same sync passphrase?" : "";
  await writeJson(configFile(), config);
}

export function syncNow() {
  if (!enabled()) return Promise.resolve(syncStatus());
  if (busy) return busy;
  busy = (async () => {
    publish();
    try {
      await runSync();
    } catch (error) {
      config.lastError = String(error?.message ?? error).slice(0, 300);
      await writeJson(configFile(), config).catch(() => {});
    } finally {
      busy = null;
      publish();
    }
    return syncStatus();
  })();
  return busy;
}

function stopTimers() {
  for (const timer of timers) clearTimeout(timer);
  timers = [];
  watcher?.close();
  watcher = null;
}

function startTimers() {
  stopTimers();
  if (!enabled()) return;
  timers.push(setTimeout(() => { void syncNow(); }, Number(process.env.FOX_SYNC_FIRST_MS) || FIRST_SYNC_MS));
  timers.push(setInterval(() => { void syncNow(); }, SYNC_EVERY_MS));
  for (const timer of timers) timer.unref?.();
  // Another PC's file arrived through the cloud client: sync soon.
  try {
    let pending = null;
    watcher = watch(join(config.folder, DEVICES), (_event, name) => {
      if (!name || !String(name).endsWith(".foxsync") || String(name).startsWith(config.deviceId)) return;
      clearTimeout(pending);
      pending = setTimeout(() => { void syncNow(); }, 4000);
    });
    watcher.on("error", () => {});
  } catch {
    // The folder may not exist yet; the timer still syncs.
  }
}

/* Setting up and turning off. */
function folderInfo(folder) {
  return { folder, existing: existsSync(join(folder, HEADER)) };
}

async function pickFolder() {
  const [first] = cloudFolders();
  const picked = await dialog.showOpenDialog(ctx.settingsWindow, {
    title: "Choose a folder that your cloud storage syncs",
    defaultPath: first?.path ?? app.getPath("documents"),
    properties: ["openDirectory", "createDirectory"]
  });
  const folder = picked.filePaths?.[0];
  if (picked.canceled || !folder) return { cancelled: true };
  return folderInfo(folder);
}

async function setUp({ folder, passphrase, types, deviceName }) {
  if (typeof folder !== "string" || !folder) throw new Error("Choose a folder first.");
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows can't protect the sync key on this PC.");
  await mkdir(join(folder, DEVICES), { recursive: true });
  const headerPath = join(folder, HEADER);
  let joined = false;
  if (existsSync(headerPath)) {
    key = await unlockFolder(JSON.parse(await readFile(headerPath, "utf8")), String(passphrase ?? ""));
    joined = true;
  } else {
    if (String(passphrase ?? "").length < MIN_PASSPHRASE) throw new Error(`Use a sync passphrase of at least ${MIN_PASSPHRASE} characters.`);
    const created = await createFolderHeader(String(passphrase));
    key = created.key;
    await writeJson(headerPath, created.header);
  }
  config = {
    folder,
    deviceId: config?.deviceId ?? randomUUID(),
    deviceName: String(deviceName || hostname()).slice(0, 80),
    types: SYNC_TYPES.filter(type => (Array.isArray(types) ? types : DEFAULT_SYNC_TYPES).includes(type)),
    encryptedKey: Buffer.from(safeStorage.encryptString(key.toString("base64"))).toString("base64"),
    lastSync: null,
    lastError: ""
  };
  ledger = {};
  await writeJson(configFile(), config);
  await writeJson(ledgerFile(), ledger);
  startTimers();
  await syncNow();
  return { joined, status: syncStatus() };
}

async function setTypes(types) {
  if (!config) throw new Error("Sync is off.");
  config.types = SYNC_TYPES.filter(type => (Array.isArray(types) ? types : []).includes(type));
  // A type switched off and on again starts over, so this PC doesn't delete what others have.
  for (const type of Object.keys(ledger)) if (!config.types.includes(type)) delete ledger[type];
  await writeJson(configFile(), config);
  await writeJson(ledgerFile(), ledger);
  void syncNow();
  return syncStatus();
}

async function turnOff({ removeMine = false } = {}) {
  stopTimers();
  if (removeMine && config?.folder) await rm(join(config.folder, DEVICES, `${config.deviceId}.foxsync`), { force: true }).catch(() => {});
  config = null;
  key = null;
  ledger = {};
  otherDevices = [];
  await rm(configFile(), { force: true });
  await rm(ledgerFile(), { force: true });
  publish();
  return syncStatus();
}

// "Tabs from other devices" in the Squelch menu.
export function otherDeviceTabsMenu() {
  const devices = otherDevices.filter(device => device.tabs.length);
  if (!devices.length) return null;
  return {
    label: "Tabs from other devices",
    submenu: devices.map(device => ({
      label: device.deviceName.replaceAll("&", "&&"),
      submenu: [
        ...device.tabs.slice(0, 40).map(tab => ({ label: (tab.title || tab.url).slice(0, 70).replaceAll("&", "&&"), click: () => ctx.tabManager.createTab(tab.url) })),
        { type: "separator" },
        { label: `Open all ${device.tabs.length}`, click: () => { for (const tab of device.tabs) ctx.tabManager.createTab(tab.url, { background: true }); } }
      ]
    }))
  };
}

export async function startSync() {
  config = await readJson(configFile(), null);
  if (config?.encryptedKey && safeStorage.isEncryptionAvailable()) {
    try {
      key = Buffer.from(safeStorage.decryptString(Buffer.from(config.encryptedKey, "base64")), "base64");
    } catch {
      key = null;
      config.lastError = "This PC couldn't unlock the sync key. Set up sync again.";
    }
  }
  ledger = (await readJson(ledgerFile(), {})) ?? {};
  startTimers();
  // One last sync when Squelch closes, so the other PCs see this session's changes.
  app.on("will-quit", event => {
    if (quitSynced || !enabled()) return;
    event.preventDefault();
    quitSynced = true;
    holdingQuit = true;
    const done = () => {
      holdingQuit = false;
      app.quit();
    };
    const timeout = setTimeout(done, 8000);
    void syncNow().finally(() => {
      clearTimeout(timeout);
      done();
    });
  });
}

export function registerSync() {
  ctx.loginSetting("fox:settings:sync:get", () => ({ sync: syncStatus() }));
  ctx.loginSetting("fox:settings:sync:pick-folder", () => pickFolder());
  ctx.loginSetting("fox:settings:sync:folder-info", input => folderInfo(String(input.folder ?? "")));
  ctx.loginSetting("fox:settings:sync:setup", async input => ({ ...(await setUp(input)) }));
  ctx.loginSetting("fox:settings:sync:now", async () => ({ sync: await syncNow() }));
  ctx.loginSetting("fox:settings:sync:types", async input => ({ sync: await setTypes(input.types) }));
  ctx.loginSetting("fox:settings:sync:off", async input => ({ sync: await turnOff({ removeMine: Boolean(input.removeMine) }) }));
}

