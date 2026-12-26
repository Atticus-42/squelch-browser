// Automatic updates for the public edition (installed with the Inno Setup installer only). When the
// daily release check (release-check.mjs) finds a newer version, this downloads that release's signed
// manifest, checks the Ed25519 signature against the key compiled into Squelch (update-key.mjs), then
// downloads the installer it names and checks its size and SHA-256. Only then is the update "ready";
// it installs silently when Squelch closes (or at once with Restart to update).
//
// The rule that matters: nothing runs unless its bytes were covered by a signature from the release
// key. A compromised GitHub account, release asset, CDN or network can at worst stop updates, never
// choose what runs. Every URL is built here from the version (never taken from an API answer), every
// request is an anonymous GET with credentials omitted, and every answer has a size cap.
//
// Everything takes its network, clock and process spawner as arguments so it can be tested offline.
import { createHash, createPublicKey, verify } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";

import { CHECK_INTERVAL_MS, RELEASES_API, createReleaseChecker, isNewerVersion, parseVersion } from "./release-check.mjs";

// GitHub answers a release download with a redirect to its file storage, which today is
// https://release-assets.githubusercontent.com (earlier https://objects.githubusercontent.com).
// Those two are listed in outbound-connections.mjs; the address Squelch asks for is always this one.
export const DOWNLOAD_BASE = "https://github.com/Atticus-42/squelch-browser/releases/download";
export const MANIFEST_NAME = "squelch-update.json";
export const SIGNATURE_NAME = "squelch-update.json.sig";
export const MAX_MANIFEST_BYTES = 16 * 1024;
export const MAX_SIGNATURE_BYTES = 1024;
export const MAX_SETUP_BYTES = 500 * 1024 * 1024;
// Installs started for one version before Squelch gives up on installing it by itself.
export const MAX_INSTALL_ATTEMPTS = 2;
// After a failed download, wait this long before trying again (the check itself is daily).
export const RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
const MANIFEST_TIMEOUT_MS = 20_000;
// A large installer on a slow line: generous, but a stalled download still ends.
const SETUP_TIMEOUT_MS = 60 * 60 * 1000;
// Inno Setup switches for a quiet install with no wizard, no questions and no reboot.
// /NORESTARTAPPLICATIONS: squelch.iss sets RestartApplications=yes for the wizard; after an update on
// close, a Squelch still shutting down must not be started again by Windows' Restart Manager. Only
// /RELAUNCH=1 (Restart to update) starts it again.
export const INSTALL_ARGS = Object.freeze(["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/SP-", "/NOCANCEL", "/NORESTARTAPPLICATIONS"]);

// The same name scripts/build-installer.mjs gives the installer (a test keeps the two in step).
export const setupFileName = version => `Squelch-Browser-Setup-${version}.exe`;

export class UpdateError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const fail = (code, message) => { throw new UpdateError(code, message); };

export const releaseUrls = (version, base = DOWNLOAD_BASE) => {
  const folder = `${base}/v${encodeURIComponent(version)}`;
  return { manifest: `${folder}/${MANIFEST_NAME}`, signature: `${folder}/${SIGNATURE_NAME}`, setup: name => `${folder}/${encodeURIComponent(name)}` };
};

/* Signatures */

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;

export function publicKeyFrom(base64) {
  const text = String(base64 ?? "").trim();
  if (!BASE64.test(text)) fail("key", "The update key isn't valid.");
  const key = createPublicKey({ key: Buffer.from(text, "base64"), format: "der", type: "spki" });
  if (key.asymmetricKeyType !== "ed25519") fail("key", "The update key isn't an Ed25519 key.");
  return key;
}

// True only for a well-formed base64 Ed25519 signature that the key accepts over exactly these bytes.
export function signatureValid(bytes, signatureText, publicKeyBase64) {
  const text = String(signatureText ?? "").trim();
  if (!BASE64.test(text)) return false;
  const signature = Buffer.from(text, "base64");
  if (signature.length !== 64) return false;
  try {
    return verify(null, bytes, publicKeyFrom(publicKeyBase64), signature);
  } catch {
    return false;
  }
}

/* The manifest */

const HEX64 = /^[0-9a-f]{64}$/u;
// Accepts the manifest only when every rule holds; returns { version, released, setup } or throws an
// UpdateError. tagVersion is the latest release's tag (without "v"), so an older signed manifest
// replayed under a newer release is refused, and so is anything not newer than what runs now.
export function verifyManifest({ manifestBytes, signature, publicKey, tagVersion, currentVersion }) {
  const bytes = Buffer.from(manifestBytes ?? []);
  if (bytes.length === 0 || bytes.length > MAX_MANIFEST_BYTES) fail("manifest-size", "The update manifest has the wrong size.");
  if (String(signature ?? "").length > MAX_SIGNATURE_BYTES) fail("signature", "The update signature is too large.");
  // The signature is checked before the content is even parsed.
  if (!signatureValid(bytes, signature, publicKey)) fail("signature", "The update's signature is not valid.");
  let manifest;
  try {
    manifest = JSON.parse(bytes.toString("utf8"));
  } catch {
    fail("manifest", "The update manifest couldn't be read.");
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) fail("manifest", "The update manifest couldn't be read.");
  if (manifest.schema !== 1) fail("manifest", "The update manifest has an unknown format.");
  if (manifest.product !== "squelch-browser") fail("manifest", "The update manifest is for another product.");
  const version = manifest.version;
  if (typeof version !== "string" || !parseVersion(version) || version.startsWith("v")) fail("version", "The update manifest has no valid version.");
  if (version !== String(tagVersion ?? "").replace(/^v/u, "")) fail("version", "The update manifest doesn't match the latest release.");
  if (!isNewerVersion(version, currentVersion)) fail("version", "The update is not newer than this Squelch.");
  const setup = manifest.setup;
  if (!setup || typeof setup !== "object") fail("setup", "The update manifest names no installer.");
  // The expected name already rules out folders, but the checks stay explicit: a name is a file name.
  if (typeof setup.name !== "string" || /[\\/:]|\.\./u.test(setup.name) || setup.name !== setupFileName(version)) fail("setup", "The update's installer has an unexpected name.");
  if (!Number.isSafeInteger(setup.size) || setup.size <= 0 || setup.size > MAX_SETUP_BYTES) fail("setup", "The update's installer has an unexpected size.");
  if (typeof setup.sha256 !== "string" || !HEX64.test(setup.sha256)) fail("setup", "The update's installer has no valid checksum.");
  return { version, released: typeof manifest.released === "string" ? manifest.released : "", setup: { name: setup.name, size: setup.size, sha256: setup.sha256 } };
}

/* Downloads */

const requestOptions = timeoutMs => ({ credentials: "omit", cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });

async function* chunksOf(response) {
  const body = response.body;
  if (!body) return;
  for await (const chunk of body) yield chunk instanceof Uint8Array ? chunk : Buffer.from(chunk);
}

// Where an answer may come from after redirects: GitHub itself and its release file storage, over
// https. Anything else (a redirect to another host, a downgrade to http) is refused before a byte is
// read. The signature would refuse forged bytes anyway; this keeps a hijacked redirect from even
// feeding Squelch a 500 MB download. allowedOrigins adds the local test feed (see testOverrides).
export const ALLOWED_DOWNLOAD_HOSTS = Object.freeze(["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"]);
export function answerFromAllowedHost(responseUrl, allowedOrigins = []) {
  let parsed;
  try {
    parsed = new URL(String(responseUrl ?? ""));
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (parsed.protocol === "https:" && ALLOWED_DOWNLOAD_HOSTS.includes(parsed.hostname)) return true;
  return allowedOrigins.includes(parsed.origin);
}
// Only a local http address counts as a test feed's origin.
export const localOriginOf = base => {
  try {
    const parsed = new URL(base);
    return parsed.protocol === "http:" && ["127.0.0.1", "localhost"].includes(parsed.hostname) ? [parsed.origin] : [];
  } catch {
    return [];
  }
};

async function request(fetchImpl, url, timeoutMs, allowedOrigins = []) {
  let response;
  try {
    response = await fetchImpl(url, { ...requestOptions(timeoutMs), mayFollow: to => answerFromAllowedHost(to, allowedOrigins) });
  } catch (error) {
    if (error?.code === "redirect") fail("redirect", "The update download was sent somewhere other than GitHub.");
    fail("network", error?.name === "TimeoutError" || error?.name === "AbortError" ? "GitHub didn't answer in time." : "Couldn't reach GitHub.");
  }
  if (!response.ok) fail("network", `GitHub answered with status ${response.status}.`);
  if (!answerFromAllowedHost(response.url, allowedOrigins)) {
    // Not read, so the connection can close.
    try { await response.body?.cancel?.(); } catch { /* already closed */ }
    fail("redirect", "The update download was sent somewhere other than GitHub.");
  }
  return response;
}

// A small file, read whole but never past maxBytes.
export async function fetchCapped({ fetchImpl, url, maxBytes, timeoutMs = MANIFEST_TIMEOUT_MS, allowedOrigins = [] }) {
  const response = await request(fetchImpl, url, timeoutMs, allowedOrigins);
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) fail("too-large", "An update file is larger than allowed.");
  const parts = [];
  let total = 0;
  for await (const chunk of chunksOf(response)) {
    total += chunk.length;
    if (total > maxBytes) fail("too-large", "An update file is larger than allowed.");
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

// Streams the installer to <dir>/<name>.partial while hashing it, stops as soon as it is longer than
// the manifest says, and renames it to <dir>/<name> only when size and SHA-256 both match. Any
// failure deletes the partial file. Resolves to the final path.
export async function downloadSetup({ fetchImpl, url, dir, name, size, sha256, timeoutMs = SETUP_TIMEOUT_MS, allowedOrigins = [] }) {
  mkdirSync(dir, { recursive: true });
  const finalPath = join(dir, name);
  const partial = `${finalPath}.partial`;
  let handle = null;
  try {
    const response = await request(fetchImpl, url, timeoutMs, allowedOrigins);
    const declared = Number(response.headers?.get?.("content-length"));
    if (Number.isFinite(declared) && declared > size) fail("too-large", "The installer is larger than the manifest says.");
    handle = await open(partial, "w");
    const hash = createHash("sha256");
    let total = 0;
    for await (const chunk of chunksOf(response)) {
      total += chunk.length;
      if (total > size) fail("too-large", "The installer is larger than the manifest says.");
      hash.update(chunk);
      await handle.write(chunk);
    }
    await handle.close();
    handle = null;
    if (total !== size) fail("size", "The installer download was incomplete.");
    if (hash.digest("hex") !== sha256) fail("hash", "The installer doesn't match the signed checksum.");
    await rm(finalPath, { force: true });
    await rename(partial, finalPath);
    return finalPath;
  } catch (error) {
    await handle?.close().catch(() => {});
    await rm(partial, { force: true }).catch(() => {});
    throw error instanceof UpdateError ? error : new UpdateError("network", "The installer download failed.");
  }
}

// Synchronous on purpose: it runs while Squelch is quitting, when nothing asynchronous may finish.
export function hashFileSync(file) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = openSync(file, "r");
  try {
    let read;
    while ((read = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, read));
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/* Where updates may install */

// Only a packaged Squelch installed by the Inno Setup installer (its uninstaller sits next to the exe)
// installs updates by itself. The ZIP edition and runs from source keep the notice.
export const autoInstallSupported = ({ packaged, execPath, exists = existsSync }) => Boolean(packaged && execPath && exists(join(dirname(execPath), "unins000.exe")));

// End-to-end tests (the harness sets FOX_E2E_OUT) may point Squelch at a local feed and a throwaway
// key. Outside that environment, and for anything but a local http address, these are ignored.
export function testOverrides(env = process.env) {
  if (!env.FOX_E2E_OUT) return {};
  const overrides = {};
  const base = String(env.FOX_UPDATE_FEED_BASE ?? "").replace(/\/+$/u, "");
  if (/^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}(?:\/[\w.-]+)*$/u.test(base)) {
    overrides.apiUrl = `${base}/latest`;
    overrides.downloadBase = `${base}/download`;
  }
  if (env.FOX_UPDATE_TEST_PUBLIC_KEY) {
    try {
      publicKeyFrom(env.FOX_UPDATE_TEST_PUBLIC_KEY);
      overrides.publicKey = String(env.FOX_UPDATE_TEST_PUBLIC_KEY).trim();
    } catch {
      // A broken test key is simply not used.
    }
  }
  return overrides;
}

/* The staged update */

const STATE_FILE = "state.json";

// The staged record keeps the signed manifest and its signature, so the signature can be checked
// again from the compiled key before anything is started: the state file sits in the profile, and a
// record somebody edited must not be able to name a different file or checksum.
function cleanState(saved) {
  const staged = saved?.staged;
  const validStaged = staged && typeof staged === "object" && typeof staged.version === "string" && parseVersion(staged.version)
    && staged.name === setupFileName(staged.version) && Number.isSafeInteger(staged.size) && staged.size > 0 && HEX64.test(String(staged.sha256))
    && typeof staged.manifest === "string" && staged.manifest.length <= 2 * MAX_MANIFEST_BYTES && typeof staged.signature === "string" && staged.signature.length <= MAX_SIGNATURE_BYTES
    ? { version: staged.version, name: staged.name, size: staged.size, sha256: staged.sha256, manifest: staged.manifest, signature: staged.signature } : null;
  const attempts = {};
  for (const [version, count] of Object.entries(saved?.attempts ?? {})) if (parseVersion(version) && Number.isSafeInteger(count) && count > 0) attempts[version] = count;
  const failure = saved?.failure && typeof saved.failure.version === "string" && Number.isFinite(saved.failure.at)
    ? { version: saved.failure.version, at: saved.failure.at } : null;
  return {
    staged: validStaged,
    attempts,
    gaveUp: typeof saved?.gaveUp === "string" && parseVersion(saved.gaveUp) ? saved.gaveUp : "",
    failure
  };
}

/* Keeps one staged update in <dir> (normally <userData>/updates) with a small state file beside it:
   which version is staged, how many installs were started for each version (the loop guard), the
   version given up on, and the last failed download (for the retry delay). */
export function createReleaseUpdater({
  currentVersion, dir, fetchImpl, publicKey, downloadBase = DOWNLOAD_BASE, now = Date.now, spawnImpl = spawn,
  onChange = () => {}, setupTimeoutMs = SETUP_TIMEOUT_MS
}) {
  const stateFile = join(dir, STATE_FILE);
  // Empty for GitHub; the local test feed's origin when testOverrides() pointed Squelch at one.
  const allowedOrigins = downloadBase === DOWNLOAD_BASE ? [] : localOriginOf(downloadBase);
  let saved = cleanState(null);
  let status = "idle";
  let error = "";
  let busy = null;

  const snapshot = () => ({
    status: saved.staged ? "ready" : status,
    ready: Boolean(saved.staged),
    readyVersion: saved.staged?.version ?? "",
    gaveUp: saved.gaveUp,
    error
  });
  const changed = () => onChange(snapshot());
  // The staged record is believed only while its stored manifest still carries a valid signature
  // and says exactly what the record says.
  const trusted = staged => {
    try {
      const manifest = verifyManifest({ manifestBytes: Buffer.from(staged.manifest, "base64"), signature: staged.signature, publicKey, tagVersion: staged.version, currentVersion });
      return manifest.setup.name === staged.name && manifest.setup.size === staged.size && manifest.setup.sha256 === staged.sha256;
    } catch {
      return false;
    }
  };
  // Written synchronously: install() runs while Squelch quits.
  const persist = () => {
    // Nothing to remember and no folder yet: don't create one just to say so.
    if (!saved.staged && !saved.gaveUp && !saved.failure && !Object.keys(saved.attempts).length && !existsSync(dir)) return;
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${stateFile}.tmp`, JSON.stringify(saved));
      renameSync(`${stateFile}.tmp`, stateFile);
    } catch {
      // A full or read-only disk: the guard falls back to what is in memory for this run.
    }
  };
  const stagedPath = () => (saved.staged ? join(dir, saved.staged.name) : null);
  // Everything in the folder except the state file and the file to keep.
  const removeOthers = keep => {
    let names = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (name === STATE_FILE || name === keep) continue;
      try {
        rmSync(join(dir, name), { force: true, recursive: true });
      } catch {
        // Still in use (the installer that just ran may not have exited yet): gone at the next tidy.
      }
    }
  };

  function load() {
    try {
      saved = cleanState(JSON.parse(readFileSync(stateFile, "utf8")));
    } catch {
      saved = cleanState(null);
    }
    const staged = saved.staged;
    if (staged && !isNewerVersion(staged.version, currentVersion)) {
      // The update went in (or something newer did): clean up after it.
      saved = { ...saved, staged: null, attempts: {}, failure: null };
    } else if (staged && (saved.attempts[staged.version] ?? 0) >= MAX_INSTALL_ATTEMPTS) {
      // Two installs started and Squelch is still older: stop trying and fall back to the notice.
      saved = { ...saved, staged: null, gaveUp: staged.version };
    } else if (staged && (!trusted(staged) || !existsSync(join(dir, staged.name)))) {
      saved = { ...saved, staged: null };
    }
    if (saved.gaveUp && !isNewerVersion(saved.gaveUp, currentVersion)) saved.gaveUp = "";
    removeOthers(saved.staged?.name);
    persist();
    return snapshot();
  }

  // Whether prepare() would do anything for this version right now. force: the person asked
  // (Check for updates), so the wait after a failed download doesn't apply.
  function wants(version, { force = false } = {}) {
    if (!isNewerVersion(version, currentVersion) || saved.gaveUp === version) return false;
    if (saved.staged && !isNewerVersion(version, saved.staged.version)) return false;
    const failure = saved.failure;
    return force || !(failure && failure.version === version && now() - failure.at >= 0 && now() - failure.at < RETRY_AFTER_MS);
  }

  function prepare(version, { force = false } = {}) {
    if (busy) return busy;
    if (!wants(version, { force })) return Promise.resolve(snapshot());
    busy = (async () => {
      status = "downloading";
      error = "";
      changed();
      try {
        const urls = releaseUrls(version, downloadBase);
        const [manifestBytes, signature] = await Promise.all([
          fetchCapped({ fetchImpl, url: urls.manifest, maxBytes: MAX_MANIFEST_BYTES, allowedOrigins }),
          fetchCapped({ fetchImpl, url: urls.signature, maxBytes: MAX_SIGNATURE_BYTES, allowedOrigins })
        ]);
        const manifest = verifyManifest({ manifestBytes, signature: signature.toString("utf8"), publicKey, tagVersion: version, currentVersion });
        await downloadSetup({ fetchImpl, url: urls.setup(manifest.setup.name), dir, ...manifest.setup, timeoutMs: setupTimeoutMs, allowedOrigins });
        // Only one staged update: a newer one replaces the older.
        saved = { ...saved, staged: { version: manifest.version, ...manifest.setup, manifest: manifestBytes.toString("base64"), signature: signature.toString("utf8").trim() }, failure: null };
        removeOthers(manifest.setup.name);
        status = "idle";
      } catch (failure) {
        saved = { ...saved, failure: { version, at: now() } };
        status = "error";
        error = String(failure?.message ?? failure).slice(0, 200);
      }
      persist();
      changed();
      return snapshot();
    })().finally(() => { busy = null; });
    return busy;
  }

  // True when the staged installer is still exactly what the signed manifest names: the signature
  // is checked again and the file hashed again, because both sat in the profile and could have been
  // changed since. A staged update that fails this is dropped. Synchronous (it runs from will-quit).
  function stagedIntact() {
    const staged = saved.staged;
    const file = stagedPath();
    if (!staged || !file) return false;
    let intact = false;
    try {
      intact = trusted(staged) && statSync(file).size === staged.size && hashFileSync(file) === staged.sha256;
    } catch {
      intact = false;
    }
    if (intact) return true;
    try { rmSync(file, { force: true }); } catch { /* in use: tidy() removes it later */ }
    saved = { ...saved, staged: null };
    persist();
    changed();
    return false;
  }

  // Starts the staged installer, detached, so it runs after Squelch has gone; only after
  // stagedIntact() passes. Returns true when the installer was started.
  function install({ relaunch = false } = {}) {
    if (!stagedIntact()) return false;
    const staged = saved.staged;
    const file = stagedPath();
    saved = { ...saved, attempts: { ...saved.attempts, [staged.version]: (saved.attempts[staged.version] ?? 0) + 1 } };
    persist();
    const child = spawnImpl(file, [...INSTALL_ARGS, ...(relaunch ? ["/RELAUNCH=1"] : [])], { cwd: dir, detached: true, stdio: "ignore", windowsHide: true });
    // Spawning can fail after the call returns (antivirus, EACCES); unhandled, that error would be
    // thrown while Squelch quits. The attempt is already counted, so the loop guard still applies.
    child?.on?.("error", () => {});
    child?.unref?.();
    return true;
  }

  // The person switched automatic updates off: no staged installer stays behind.
  function discard() {
    if (!saved.staged) return;
    saved = { ...saved, staged: null };
    removeOthers(null);
    persist();
    changed();
  }

  // Removes leftovers (a partial download from a run that was closed, an installer that was still
  // in use at start-up). Not while a download is writing its partial file.
  const tidy = () => { if (!busy) removeOthers(saved.staged?.name); };

  return { load, prepare, wants, install, stagedIntact, discard, tidy, snapshot, isBusy: () => Boolean(busy), stagedPath };
}

/* What to do when Squelch quits */

// How long after "Restart to update" the quit must have happened. Sync may hold the quit for a last
// upload (up to 8 s), but will-quit has fired by then; if it hasn't, something (a page's "Leave
// site?") cancelled the quit, and a later ordinary close must not start Squelch again.
export const RESTART_CANCELLED_AFTER_MS = 30_000;

/* Decides, at will-quit, whether the staged installer starts and whether Squelch comes back after it.
   restartRequested(): "Restart to update" was chosen. sessionEnding(): Windows is shutting down or
   logging off; an installer started then would be killed halfway, so the update waits for the next
   close instead (the staged file stays). Timers come in as arguments so this can be tested. */
export function createQuitPlan({ setTimer = setTimeout, clearTimer = clearTimeout, cancelAfterMs = RESTART_CANCELLED_AFTER_MS } = {}) {
  let relaunch = false;
  let ending = false;
  let timer = null;
  const stopTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  return {
    restartRequested() {
      relaunch = true;
      stopTimer();
      timer = setTimer(() => { timer = null; relaunch = false; }, cancelAfterMs);
    },
    sessionEnding() { ending = true; },
    atQuit() {
      stopTimer();
      return { install: !ending, relaunch: relaunch && !ending };
    }
  };
}

/* The check and the update together */

const NOT_INSTALLED_NOTE = "This copy of Squelch wasn't set up with the installer, so it tells you about new versions instead of installing them.";

/* What the Electron side (features/release-updates-ui.mjs) talks to: the daily check plus, in "auto"
   mode on an installed Squelch (supported), the download and install of what the check found.
   The rules live here so they can be tested: "notify" and "off" never download anything, a copy
   that can't install by itself (the ZIP edition, a run from source) never downloads either, and the
   "is available" notice is held back only while an automatic update is still possible.
   onAvailable(release) and onReady({ version }) show the two toasts; each returns false when there
   was no window to show it in, and is then tried again on a later tick. */
export function createReleaseUpdates({
  currentVersion, fetchImpl, getMode, supported, store, dir, publicKey, apiUrl = RELEASES_API, downloadBase = DOWNLOAD_BASE,
  now = Date.now, spawnImpl = spawn, intervalMs = CHECK_INTERVAL_MS, onChange = () => {}, onAvailable = () => false, onReady = () => false
}) {
  const active = () => Boolean(supported) && getMode() === "auto";
  let working = null;
  // The version whose "ready" toast still has to be shown (staged during this run).
  let readyToAnnounce = "";
  const changed = () => onChange(snapshot());
  const updater = createReleaseUpdater({ currentVersion, dir, fetchImpl, publicKey, downloadBase, now, spawnImpl, onChange: changed });
  const checker = createReleaseChecker({
    currentVersion, fetchImpl, getMode, store, now, intervalMs, apiUrl, onChange: changed,
    // While Squelch is getting the update by itself, "is ready" will follow; the "is available"
    // notice is only for when it can't (or gave up).
    onAvailable: release => (active() && (updater.isBusy() || updater.snapshot().ready || updater.wants(release.version)) ? false : onAvailable(release))
  });

  function snapshot() {
    const check = checker.snapshot();
    const update = updater.snapshot();
    const status = update.ready ? "ready" : active() && update.status === "downloading" && check.latest ? "downloading" : check.status;
    return {
      ...check,
      status,
      ready: update.ready,
      readyVersion: update.readyVersion,
      autoInstall: active(),
      // Two installs of this version were started and Squelch is still the old one.
      installFailed: Boolean(check.latest && update.gaveUp === check.latest.version),
      updateError: active() && check.latest && !update.ready ? update.error : "",
      note: getMode() === "auto" && !supported ? NOT_INSTALLED_NOTE : ""
    };
  }

  function announceReady() {
    const update = updater.snapshot();
    if (!update.ready || readyToAnnounce !== update.readyVersion) return;
    if (onReady({ version: update.readyVersion })) readyToAnnounce = "";
  }

  // Downloads and verifies the newest release when that is allowed and still to do.
  function prepare({ force = false } = {}) {
    if (working) return working;
    const latest = checker.snapshot().latest;
    if (!active() || !latest || !updater.wants(latest.version, { force })) return Promise.resolve(snapshot());
    working = (async () => {
      const result = await updater.prepare(latest.version, { force });
      // The mode may have changed while the download ran.
      if (!active()) updater.discard();
      else if (result.ready && result.readyVersion === latest.version) {
        readyToAnnounce = latest.version;
        announceReady();
      } else {
        // It didn't work out: fall back to telling the person the version exists.
        await checker.announcePending();
      }
      return snapshot();
    })().finally(() => { working = null; });
    return working;
  }

  async function load() {
    await checker.load();
    updater.load();
    if (!active()) updater.discard();
    return snapshot();
  }

  // The scheduled path: the daily check when due, then whatever is left to download or announce.
  async function tick() {
    updater.tidy();
    await checker.checkIfDue();
    await prepare();
    announceReady();
    return snapshot();
  }

  // "Check for updates": asks now, and answers as soon as the check is done; a download it starts
  // carries on in the background (settled() resolves when that is over).
  async function check() {
    await checker.check({ manual: true });
    void prepare({ force: true });
    return snapshot();
  }

  // Call after the mode setting changed.
  function modeChanged() {
    if (!active()) updater.discard();
    else void prepare();
    changed();
  }

  return {
    load, tick, check, modeChanged, snapshot,
    settled: () => working ?? Promise.resolve(snapshot()),
    releaseUrl: () => checker.releaseUrl(),
    // Both re-check the signature and the file's hash first; see createReleaseUpdater.
    stagedIntact: () => updater.stagedIntact(),
    // Only while automatic updates are on and possible: a staged file never outlives the setting.
    install: options => (active() ? updater.install(options) : false)
  };
}
