// Crash-safe file writes that survive Windows lockers (Defender, the search indexer, OneDrive).
// Write to a unique temp file next to the target, then rename over it. A rename can fail for a moment
// with EPERM/EACCES/EBUSY while something else holds the file, so it is retried a few times with a
// short random pause. If it still fails the temp file is removed and the error is thrown, so the old
// file stays whole and no ".tmp" litter is left behind.
import { randomUUID } from "node:crypto";
import * as nodeFs from "node:fs";
import { dirname } from "node:path";

export const RENAME_RETRIES = 4;
const MIN_DELAY_MS = 40;
const MAX_DELAY_MS = 160;
const RETRYABLE = new Set(["EPERM", "EACCES", "EBUSY"]);

export const isRetryableRenameError = error => RETRYABLE.has(error?.code);

const jitter = random => Math.round(MIN_DELAY_MS + random() * (MAX_DELAY_MS - MIN_DELAY_MS));

// Blocks the thread for a moment; only used by the sync variant (quit paths), never in normal browsing.
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const tempName = filePath => `${filePath}.${randomUUID()}.tmp`;

export function atomicWriteFileSync(filePath, data, {
  mode = 0o600, fs = nodeFs, sleep = sleepSync, random = Math.random, retries = RENAME_RETRIES
} = {}) {
  fs.mkdirSync(dirname(filePath), { recursive: true });
  const temporary = tempName(filePath);
  try {
    fs.writeFileSync(temporary, data, { mode });
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(temporary, filePath);
        return;
      } catch (error) {
        if (!isRetryableRenameError(error) || attempt >= retries) throw error;
        sleep(jitter(random));
      }
    }
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); } catch { /* nothing more to clean */ }
    throw error;
  }
}

export async function atomicWriteFile(filePath, data, {
  mode = 0o600, fs = nodeFs.promises,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), random = Math.random, retries = RENAME_RETRIES
} = {}) {
  await fs.mkdir(dirname(filePath), { recursive: true });
  const temporary = tempName(filePath);
  try {
    await fs.writeFile(temporary, data, { mode });
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(temporary, filePath);
        return;
      } catch (error) {
        if (!isRetryableRenameError(error) || attempt >= retries) throw error;
        await sleep(jitter(random));
      }
    }
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

export const atomicWriteJsonSync = (filePath, value, options) => atomicWriteFileSync(filePath, JSON.stringify(value), options);
export const atomicWriteJson = (filePath, value, options) => atomicWriteFile(filePath, JSON.stringify(value), options);
