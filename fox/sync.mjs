// Sync between PCs through a folder you already sync (OneDrive, Google Drive, Dropbox…), with no
// account and nothing readable by the cloud: like Floccus or xBrowserSync, but file-based.
//
// The folder holds fox-sync.json (the key-derivation salt and a check value) and one encrypted
// file per PC in devices/. Each PC only ever writes its own file, so cloud sync never has two PCs
// editing the same file. A local ledger remembers when each item last changed on this PC; deletions
// become tombstones so they reach the other PCs. When two PCs changed the same item, the newer
// change wins; history visits from both PCs are kept.
import { cleanBoosts } from "./boosts.mjs";
import { createCipheriv, createDecipheriv, createHash, randomBytes as cryptoRandomBytes, scrypt } from "node:crypto";

export const SYNC_TYPES = Object.freeze(["bookmarks", "passwords", "history", "settings", "tabs"]);
export const DEFAULT_SYNC_TYPES = Object.freeze(["bookmarks", "passwords", "history", "settings", "tabs"]);
// Preferences that follow you. Certificate exceptions, download folders and update choices stay on each PC.
export const SYNC_SETTING_KEYS = Object.freeze([
  "ui", "appearance", "startPage", "search", "savedGroups", "workspaces", "blockerAllowlist", "popupAllowlist", "neverSleepSites", "memorySaverMinutes",
  "sponsorCategories", "youtubeSpeed", "youtubeQuality", "readingList", "translation", "neverSaveLogins", "sitePermissions", "mutedSites", "webPanels",
  "secureDns", "httpExceptions", "boosts", "defaultZoom"
]);
export const HISTORY_DAYS = 90;
export const TOMBSTONE_DAYS = 60;
export const MIN_PASSPHRASE = 10;
const DAY = 24 * 60 * 60 * 1000;
const FOLDER_FORMAT = "fox-sync";
const DEVICE_FORMAT = "fox-sync-device";
const CHECK = "fox-sync-check";
const KDF = Object.freeze({ N: 2 ** 15, r: 8, p: 1 });

/* Encryption: scrypt(passphrase, folder salt) -> AES-256-GCM key. */
function deriveKey(passphrase, salt, { N, r, p }) {
  return new Promise((resolve, reject) => {
    scrypt(String(passphrase).normalize("NFC"), salt, 32, { N, r, p, maxmem: 128 * N * r * 2 }, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

export function seal(key, value, randomBytes = cryptoRandomBytes) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}

export function open(key, box) {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "base64"));
  decipher.setAuthTag(Buffer.from(box.tag, "base64"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(box.data, "base64")), decipher.final()]).toString("utf8"));
}

// A new sync folder: returns fox-sync.json's content and the key.
export async function createFolderHeader(passphrase, { randomBytes = cryptoRandomBytes, now = Date.now } = {}) {
  if (typeof passphrase !== "string" || passphrase.length < MIN_PASSPHRASE) throw new Error(`Use a sync passphrase of at least ${MIN_PASSPHRASE} characters.`);
  const salt = randomBytes(16);
  const key = await deriveKey(passphrase, salt, KDF);
  return {
    key,
    header: { format: FOLDER_FORMAT, version: 1, createdAt: now(), kdf: { name: "scrypt", ...KDF, salt: salt.toString("base64") }, check: seal(key, CHECK, randomBytes) }
  };
}

// Joining an existing sync folder: checks the passphrase against the folder's check value.
export async function unlockFolder(header, passphrase) {
  if (header?.format !== FOLDER_FORMAT || header.version !== 1 || header.kdf?.name !== "scrypt") throw new Error("That folder's fox-sync.json isn't a Squelch sync file.");
  const { N, r, p } = header.kdf;
  if (![N, r, p].every(Number.isInteger) || N > 2 ** 20 || r > 16 || p > 4) throw new Error("That sync folder uses settings Squelch doesn't accept.");
  const key = await deriveKey(passphrase, Buffer.from(header.kdf.salt, "base64"), header.kdf);
  let check;
  try {
    check = open(key, header.check);
  } catch {
    throw new Error("Wrong sync passphrase.");
  }
  if (check !== CHECK) throw new Error("Wrong sync passphrase.");
  return key;
}

export function sealDevice(key, payload, randomBytes) {
  return { format: DEVICE_FORMAT, version: 1, ...seal(key, payload, randomBytes) };
}

export function openDevice(key, file) {
  if (file?.format !== DEVICE_FORMAT || file.version !== 1) throw new Error("Not a Squelch sync device file.");
  return open(key, file);
}

/* What each type looks like as keyed items. */
const hashOf = value => createHash("sha256").update(stableJson(value)).digest("base64").slice(0, 22);

export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value ?? null);
}

export const bookmarkKey = bookmark => `${bookmark.url}\u0000${bookmark.folder ?? ""}`;
export const passwordKey = login => `${login.origin}\u0000${login.username ?? ""}`;

// Local data -> Map(key -> value) for each synced type.
export function localItems(type, data, { now = Date.now } = {}) {
  const items = new Map();
  if (type === "bookmarks") {
    for (const bookmark of data ?? []) items.set(bookmarkKey(bookmark), { url: bookmark.url, title: bookmark.title ?? "", ...(bookmark.folder ? { folder: bookmark.folder } : {}) });
  } else if (type === "passwords") {
    for (const login of data ?? []) items.set(passwordKey(login), { origin: login.origin, username: login.username ?? "", password: login.password, ...(login.totp ? { totp: login.totp } : {}) });
  } else if (type === "history") {
    const since = now() - HISTORY_DAYS * DAY;
    for (const entry of data ?? []) {
      if ((entry.lastVisit ?? 0) < since) continue;
      items.set(entry.url, { url: entry.url, title: entry.title ?? "", visits: entry.visits ?? 1, lastVisit: entry.lastVisit, times: [...(entry.times ?? [])] });
    }
  } else if (type === "settings") {
    for (const key of SYNC_SETTING_KEYS) if (data?.[key] !== undefined) items.set(key, data[key]);
  }
  return items;
}

// Brings the ledger up to date with this PC's data: new or changed items get the current time,
// items that disappeared become tombstones. `exists(key)` says whether an item that left the
// synced set still exists here (history older than the window): that isn't a deletion.
export function updateLedger(ledger = {}, current, { now = Date.now, exists = () => false } = {}) {
  const at = now();
  const next = {};
  for (const [key, value] of current) {
    const hash = hashOf(value);
    const previous = ledger[key];
    next[key] = previous && !previous.deleted && previous.hash === hash ? previous : { hash, at };
  }
  for (const [key, entry] of Object.entries(ledger)) {
    if (current.has(key)) continue;
    if (entry.deleted) {
      if (at - entry.at < TOMBSTONE_DAYS * DAY) next[key] = entry;
    } else if (!exists(key)) next[key] = { deleted: true, at };
  }
  return next;
}

// This PC's records for one type: values for live items, tombstones for deleted ones.
export function recordsFor(ledger, current) {
  const records = {};
  for (const [key, entry] of Object.entries(ledger)) {
    if (entry.deleted) records[key] = { at: entry.at, deleted: true };
    else if (current.has(key)) records[key] = { at: entry.at, value: current.get(key) };
  }
  return records;
}

export function mergeHistory(a, b) {
  const times = [...new Set([...(a?.times ?? []), ...(b?.times ?? [])])].sort((x, y) => x - y).slice(-10);
  const newer = (b?.lastVisit ?? 0) > (a?.lastVisit ?? 0) ? b : a;
  return {
    url: a?.url ?? b?.url,
    title: newer?.title || a?.title || b?.title || "",
    visits: Math.max(a?.visits ?? 0, b?.visits ?? 0, times.length),
    lastVisit: Math.max(a?.lastVisit ?? 0, b?.lastVisit ?? 0),
    times
  };
}

// Folds the other PCs' records into this PC's: returns what to change locally and the new ledger.
export function mergeType(type, ledger, current, remoteRecordSets) {
  const next = { ...ledger };
  const set = new Map();
  const remove = new Set();
  const newest = new Map();
  for (const records of remoteRecordSets) {
    for (const [key, record] of Object.entries(records ?? {})) {
      if (!record || !Number.isFinite(record.at)) continue;
      if (!record.deleted && record.value === undefined) continue;
      const best = newest.get(key);
      if (!best || record.at > best.at) newest.set(key, record);
      // History from every PC counts, whichever is newest.
      if (type === "history" && !record.deleted && best && !best.deleted) newest.set(key, { ...newest.get(key), value: mergeHistory(best.value, record.value) });
    }
  }
  for (const [key, remote] of newest) {
    const local = ledger[key];
    const has = current.has(key);
    if (type === "history" && !remote.deleted && has && !local?.deleted) {
      const merged = mergeHistory(current.get(key), remote.value);
      if (stableJson(merged) !== stableJson(current.get(key))) set.set(key, merged);
      next[key] = { hash: hashOf(merged), at: Math.max(local?.at ?? 0, remote.at) };
      continue;
    }
    if (local && local.at >= remote.at) continue;
    if (remote.deleted) {
      if (has) remove.add(key);
      next[key] = { deleted: true, at: remote.at };
    } else {
      if (!has || stableJson(current.get(key)) !== stableJson(remote.value)) set.set(key, remote.value);
      next[key] = { hash: hashOf(remote.value), at: remote.at };
    }
  }
  return { set, remove, ledger: next };
}

// Keeps other PCs' files sane before trusting them.
export function cleanDevicePayload(payload) {
  if (!payload || typeof payload !== "object" || typeof payload.deviceId !== "string") return null;
  const types = {};
  for (const type of SYNC_TYPES) {
    if (type === "tabs") continue;
    const records = payload.types?.[type];
    if (records && typeof records === "object" && !Array.isArray(records)) types[type] = records;
  }
  const tabs = Array.isArray(payload.tabs)
    ? payload.tabs.filter(tab => typeof tab?.url === "string" && /^https?:\/\//u.test(tab.url)).slice(0, 200).map(tab => ({ url: tab.url.slice(0, 4096), title: String(tab.title ?? "").slice(0, 200) }))
    : [];
  return {
    deviceId: payload.deviceId.slice(0, 64),
    deviceName: String(payload.deviceName ?? "Another PC").slice(0, 80),
    updatedAt: Number.isFinite(payload.updatedAt) ? payload.updatedAt : 0,
    types,
    tabs
  };
}

// Only settings Squelch syncs, and only the right shape, are applied from other PCs.
export function acceptSetting(key, value) {
  if (!SYNC_SETTING_KEYS.includes(key)) return false;
  const arrays = ["readingList", "savedGroups", "workspaces", "blockerAllowlist", "popupAllowlist", "neverSleepSites", "sponsorCategories", "neverSaveLogins", "mutedSites", "webPanels", "httpExceptions"];
  if (arrays.includes(key)) return Array.isArray(value);
  if (key === "memorySaverMinutes" || key === "youtubeSpeed" || key === "defaultZoom") return typeof value === "number" && Number.isFinite(value);
  if (key === "youtubeQuality") return typeof value === "string" && value.length < 20;
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
