import { cleanBoosts } from "./boosts.mjs";
import { createCipheriv, createDecipheriv, randomBytes as cryptoRandomBytes, scrypt } from "node:crypto";

// Settings that travel in a backup. Certificate exceptions stay on this PC.
export const BACKUP_SETTING_KEYS = Object.freeze([
  "focusPreferences", "ui", "startPage", "bookmarks", "savedGroups", "workspaces", "blockerAllowlist", "popupAllowlist", "neverSleepSites", "memorySaverMinutes", "tabArchiveHours",
  "sponsorCategories", "youtubeSpeed", "youtubeQuality", "readingList", "translation", "neverSaveLogins", "downloads", "sitePermissions", "boosts", "defaultZoom"
]);
export const BACKUP_PARTS = Object.freeze(["settings", "passwords", "history", "tabs"]);
export const MIN_PASSWORD = 8;

const FORMAT = "fox-backup";
const KDF = Object.freeze({ N: 2 ** 15, r: 8, p: 1 });

function deriveKey(password, salt, { N, r, p }) {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFC"), salt, 32, { N, r, p, maxmem: 128 * N * r * 2 }, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

export function pickSettings(settings) {
  return Object.fromEntries(BACKUP_SETTING_KEYS.filter(key => settings?.[key] !== undefined).map(key => [key, key === "boosts" ? cleanBoosts(settings[key]) : settings[key]]));
}

// Encrypts the chosen parts with a key derived from the password (scrypt + AES-256-GCM).
export async function createBackup({ parts, password, now = Date.now, randomBytes = cryptoRandomBytes }) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) throw new Error(`Use a backup password of at least ${MIN_PASSWORD} characters.`);
  const payload = Object.fromEntries(Object.entries(parts ?? {}).filter(([name, value]) => BACKUP_PARTS.includes(name) && value !== undefined));
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveKey(password, salt, KDF);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return Buffer.from(JSON.stringify({
    format: FORMAT, version: 1, createdAt: now(),
    kdf: { name: "scrypt", ...KDF, salt: salt.toString("base64") },
    cipher: { name: "aes-256-gcm", iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64") },
    data: data.toString("base64")
  }));
}

export function inspectBackup(buffer) {
  let file;
  try {
    file = JSON.parse(Buffer.from(buffer).toString("utf8"));
  } catch {
    throw new Error("That isn't a Squelch backup file.");
  }
  if (file?.format !== FORMAT || file.version !== 1 || file.kdf?.name !== "scrypt" || file.cipher?.name !== "aes-256-gcm") {
    throw new Error("That isn't a Squelch backup file.");
  }
  const { N, r, p } = file.kdf;
  if (![N, r, p].every(Number.isInteger) || N > 2 ** 20 || r > 16 || p > 4) throw new Error("That backup uses settings Squelch doesn't accept.");
  return { createdAt: Number(file.createdAt) || null, file };
}

export async function readBackup(buffer, password) {
  const { file, createdAt } = inspectBackup(buffer);
  const key = await deriveKey(String(password ?? ""), Buffer.from(file.kdf.salt, "base64"), file.kdf);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(file.cipher.iv, "base64"));
    decipher.setAuthTag(Buffer.from(file.cipher.tag, "base64"));
    const text = Buffer.concat([decipher.update(Buffer.from(file.data, "base64")), decipher.final()]).toString("utf8");
    return { createdAt, parts: JSON.parse(text) };
  } catch {
    throw new Error("Wrong password, or the backup file is damaged.");
  }
}

export function summarizeBackup(parts) {
  const settings = parts?.settings ?? null;
  return {
    settings: settings ? { bookmarks: settings.bookmarks?.length ?? 0, workspaces: settings.workspaces?.length ?? 0, savedGroups: settings.savedGroups?.length ?? 0 } : null,
    passwords: Array.isArray(parts?.passwords) ? parts.passwords.length : null,
    history: Array.isArray(parts?.history) ? parts.history.length : null,
    tabs: Array.isArray(parts?.tabs) ? parts.tabs.length : null
  };
}
