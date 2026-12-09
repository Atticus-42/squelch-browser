// Shared "a damaged data file must never stop Squelch from opening" helpers for the JSON stores
// that are read asynchronously at startup (settings, passwords).
//
// A file that cannot be parsed is moved aside (never deleted: it may still hold something the person
// can salvage), the newest valid backup takes its place if there is one, and otherwise the store
// starts from its empty value. Problems reading the file for other reasons (permissions, a locked
// file) are not "damage": they are thrown so nothing gets overwritten by mistake.
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export const CORRUPT_KEEP = 3;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
// JSON.parse throws SyntaxError; each store's own validation throws TypeError. File system errors
// always carry a `code`, so they are never mistaken for damage.
const isDamage = error => error instanceof SyntaxError || error instanceof TypeError;
const stamp = time => new Date(time).toISOString().replace(/\.\d+Z$/u, "").replace(/[-:]/gu, "");

// One retry: antivirus and sync tools briefly lock files, and that should not look like a failure.
async function readText(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") throw error;
    await wait(100);
    return readFile(path, "utf8");
  }
}

// Keeps the newest CORRUPT_KEEP "<file>.corrupt-<time>" files. The time stamp sorts as text.
async function pruneCorrupt(filePath) {
  const prefix = `${basename(filePath)}.corrupt-`;
  const names = (await readdir(dirname(filePath))).filter(name => name.startsWith(prefix)).sort().reverse();
  await Promise.all(names.slice(CORRUPT_KEEP).map(name => rm(join(dirname(filePath), name), { force: true })));
}

async function setAside(filePath, now) {
  const target = `${filePath}.corrupt-${stamp(now())}`;
  try {
    await rename(filePath, target);
  } catch {
    return null;
  }
  try { await pruneCorrupt(filePath); } catch { /* old copies staying around is harmless */ }
  return target;
}

// Temporary file + rename, so a crash mid-write leaves the old file whole.
async function writeText(filePath, text) {
  await mkdir(dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, filePath);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

// Reads and parses `filePath`. `parse(text)` returns the value or throws a SyntaxError/TypeError for
// damaged content; `empty()` is the value for a missing file or one that is damaged without a backup.
// Returns { value, recovery } where recovery is set only when something was damaged:
// { movedTo: path or null, restoredFromBackup: boolean }.
export async function readJsonRecovering({ filePath, parse, empty, backup = true, now = Date.now }) {
  let text;
  try {
    text = await readText(filePath);
  } catch (error) {
    if (error.code === "ENOENT") return { value: empty() };
    throw error;
  }
  try {
    return { value: parse(text) };
  } catch (error) {
    if (!isDamage(error)) throw error;
  }
  const movedTo = await setAside(filePath, now);
  if (backup) {
    try {
      const backupText = await readText(`${filePath}.bak`);
      const value = parse(backupText);
      // The restored copy becomes the real file again, or the next launch would find nothing.
      await writeText(filePath, backupText).catch(() => {});
      return { value, recovery: { movedTo, restoredFromBackup: true } };
    } catch { /* no usable backup */ }
  }
  return { value: empty(), recovery: { movedTo, restoredFromBackup: false } };
}

// Atomic write. With `backup`, the file being replaced is first copied to "<file>.bak", but only if it
// still parses, so damage can never overwrite the last good copy. A failed backup never fails the save.
export async function writeJsonAtomic({ filePath, text, backup = false, parse = JSON.parse }) {
  if (backup) {
    try {
      parse(await readFile(filePath, "utf8"));
      const temporary = `${filePath}.${randomUUID()}.bak.tmp`;
      try {
        await copyFile(filePath, temporary);
        await rename(temporary, `${filePath}.bak`);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => {});
        throw error;
      }
    } catch { /* nothing valid to keep, or the copy failed: save anyway */ }
  }
  await writeText(filePath, text);
}

// The one-line notice for the toast ("<what>" is "settings", "passwords"...).
export function describeRecovery(what, recovery) {
  const kept = recovery.movedTo ? `; your old file was kept as ${basename(recovery.movedTo)}` : "";
  if (recovery.restoredFromBackup) {
    return `Squelch restored your ${what} from a backup${recovery.movedTo ? `; the damaged file was kept as ${basename(recovery.movedTo)}` : ""}`;
  }
  return `Squelch reset damaged ${what}${kept}`;
}
