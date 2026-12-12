import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DOWNLOAD_BASE, INSTALL_ARGS, MANIFEST_NAME, MAX_INSTALL_ATTEMPTS, MAX_MANIFEST_BYTES, MAX_SETUP_BYTES, RETRY_AFTER_MS, SIGNATURE_NAME,
  UpdateError, autoInstallSupported, createQuitPlan, createReleaseUpdater, createReleaseUpdates, downloadSetup, fetchCapped, hashFileSync, releaseUrls, setupFileName,
  signatureValid, testOverrides, verifyManifest
} from "../release-update.mjs";
import { UPDATE_PUBLIC_KEY } from "../update-key.mjs";
import { RELEASES_API, RELEASES_PAGE } from "../release-check.mjs";
import { installerFileName } from "../../scripts/build-installer.mjs";

// A throwaway signing key, made fresh for every run; the real private key never comes near tests.
function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"), privateKey };
}
const KEY = keyPair();
const OTHER = keyPair();
const signWith = (bytes, privateKey = KEY.privateKey) => sign(null, Buffer.from(bytes), privateKey).toString("base64");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

const SETUP = Buffer.from("MZ pretend installer bytes ".repeat(500));
const manifestOf = (version = "0.4.0", setup = {}, extra = {}) => Buffer.from(JSON.stringify({
  schema: 1, product: "squelch-browser", version, released: "2026-12-11T00:00:00.000Z",
  setup: { name: setupFileName(version), size: SETUP.length, sha256: sha(SETUP), ...setup }, ...extra
}));
const check = (manifestBytes, { signature = signWith(manifestBytes), publicKey = KEY.publicKey, tagVersion = "0.4.0", currentVersion = "0.3.0" } = {}) =>
  verifyManifest({ manifestBytes, signature, publicKey, tagVersion, currentVersion });
const code = expected => error => error instanceof UpdateError && error.code === expected;

const tempDir = t => {
  const dir = mkdtempSync(join(tmpdir(), "squelch-update-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// A fetch that serves files by URL, in chunks, and records what it was asked.
// redirects maps a URL to where the answer finally came from (response.url after redirects).
function feed(files, { chunk = 1000, headers = {}, redirects = {} } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const body = files[url];
    if (body instanceof Error) throw body;
    if (body === undefined) return { ok: false, status: 404, headers: new Headers(), body: null };
    const bytes = Buffer.from(body);
    async function* stream() {
      for (let at = 0; at < bytes.length; at += chunk) yield new Uint8Array(bytes.subarray(at, at + chunk));
    }
    return { ok: true, status: 200, url: redirects[url] ?? url, headers: new Headers(headers[url] ?? {}), body: stream() };
  };
  return { fetchImpl, calls };
}
const releaseFiles = (version = "0.4.0", { manifest = manifestOf(version), signature = signWith(manifest), setup = SETUP } = {}) => {
  const urls = releaseUrls(version);
  return { [urls.manifest]: manifest, [urls.signature]: signature, [urls.setup(setupFileName(version))]: setup };
};

test("the compiled key is an Ed25519 public key and the installer names agree with the build script", () => {
  const bytes = Buffer.from("x");
  // A valid-looking signature that this key did not make is refused (and the key parses).
  assert.equal(signatureValid(bytes, signWith(bytes), UPDATE_PUBLIC_KEY), false);
  assert.equal(setupFileName("0.4.0"), installerFileName("0.4.0"));
  assert.equal(setupFileName("1.0.0-beta.2"), installerFileName("1.0.0-beta.2"));
});

test("a manifest signed by the release key, newer and matching the tag, is accepted", () => {
  const accepted = check(manifestOf());
  assert.deepEqual(accepted, { version: "0.4.0", released: "2026-12-11T00:00:00.000Z", setup: { name: "Squelch-Browser-Setup-0.4.0.exe", size: SETUP.length, sha256: sha(SETUP) } });
  // The tag may carry its "v".
  assert.equal(check(manifestOf(), { tagVersion: "v0.4.0" }).version, "0.4.0");
});

test("a signature from another key, a damaged signature or changed bytes are refused", () => {
  const manifest = manifestOf();
  assert.throws(() => check(manifest, { signature: signWith(manifest, OTHER.privateKey) }), code("signature"));
  assert.throws(() => check(manifest, { publicKey: OTHER.publicKey }), code("signature"));
  assert.throws(() => check(manifest, { signature: "not base64!" }), code("signature"));
  assert.throws(() => check(manifest, { signature: Buffer.alloc(32).toString("base64") }), code("signature"));
  assert.throws(() => check(manifest, { signature: "" }), code("signature"));
  assert.throws(() => check(manifest, { signature: "A".repeat(2000) }), code("signature"));
  // One byte changed after signing (here: a space added to the JSON, which parses the same).
  const tampered = Buffer.concat([manifest, Buffer.from(" ")]);
  assert.throws(() => check(tampered, { signature: signWith(manifest) }), code("signature"));
  const swapped = Buffer.from(manifest.toString().replace(sha(SETUP), "0".repeat(64)));
  assert.throws(() => check(swapped, { signature: signWith(manifest) }), code("signature"));
});

test("downgrades, the same version, and a manifest that doesn't match the release tag are refused", () => {
  assert.throws(() => check(manifestOf("0.2.0"), { tagVersion: "0.2.0" }), code("version"));
  assert.throws(() => check(manifestOf("0.3.0"), { tagVersion: "0.3.0" }), code("version"));
  // An older (genuinely signed) manifest replayed under a newer release.
  assert.throws(() => check(manifestOf("0.3.5"), { tagVersion: "0.4.0" }), code("version"));
  assert.throws(() => check(manifestOf("0.4.0"), { tagVersion: "0.4.1" }), code("version"));
  assert.throws(() => check(manifestOf("v0.4.0"), { tagVersion: "v0.4.0" }), code("version"));
  assert.throws(() => check(manifestOf("latest"), { tagVersion: "latest" }), code("version"));
  assert.throws(() => check(manifestOf("0.4.0"), { currentVersion: "garbage" }), code("version"));
});

test("installer names other than the expected one are refused, path tricks included", () => {
  for (const name of ["..\\..\\evil.exe", "../Squelch-Browser-Setup-0.4.0.exe", "C:\\Windows\\evil.exe", "sub/Squelch-Browser-Setup-0.4.0.exe",
    "Squelch-Browser-Setup-0.4.1.exe", "Squelch-Browser-Setup-0.4.0.exe:stream", "Squelch-Browser-Setup-0.4.0-test.exe", "", 5]) {
    assert.throws(() => check(manifestOf("0.4.0", { name })), code("setup"), String(name));
  }
});

test("sizes and checksums must be sensible", () => {
  for (const size of [0, -1, 1.5, MAX_SETUP_BYTES + 1, "100", null]) assert.throws(() => check(manifestOf("0.4.0", { size })), code("setup"), String(size));
  assert.equal(check(manifestOf("0.4.0", { size: MAX_SETUP_BYTES })).setup.size, MAX_SETUP_BYTES);
  for (const sha256 of ["A".repeat(64), "0".repeat(63), "g".repeat(64), null]) assert.throws(() => check(manifestOf("0.4.0", { sha256 })), code("setup"), String(sha256));
});

test("malformed, oversized or foreign manifests are refused", () => {
  assert.throws(() => check(Buffer.from("{not json")), code("manifest"));
  assert.throws(() => check(Buffer.from("[1,2]")), code("manifest"));
  assert.throws(() => check(Buffer.from("null")), code("manifest"));
  assert.throws(() => check(manifestOf("0.4.0", {}, { schema: 2 })), code("manifest"));
  assert.throws(() => check(manifestOf("0.4.0", {}, { product: "other" })), code("manifest"));
  assert.throws(() => check(Buffer.from(JSON.stringify({ schema: 1, product: "squelch-browser", version: "0.4.0" }))), code("setup"));
  assert.throws(() => check(Buffer.alloc(0)), code("manifest-size"));
  const huge = manifestOf("0.4.0", {}, { padding: "x".repeat(MAX_MANIFEST_BYTES) });
  assert.throws(() => check(huge), code("manifest-size"));
});

test("small files are read with a cap, anonymously", async () => {
  const url = `${DOWNLOAD_BASE}/v0.4.0/${MANIFEST_NAME}`;
  const net = feed({ [url]: "x".repeat(100) }, { chunk: 7 });
  assert.equal((await fetchCapped({ fetchImpl: net.fetchImpl, url, maxBytes: 100 })).length, 100);
  await assert.rejects(fetchCapped({ fetchImpl: net.fetchImpl, url, maxBytes: 99 }), code("too-large"));
  const { credentials, method, body, headers } = net.calls[0].options;
  assert.equal(credentials, "omit");
  assert.equal(method, undefined);
  assert.equal(body, undefined);
  assert.equal(headers, undefined);
  // A declared length past the cap stops before reading.
  const declared = feed({ [url]: "x" }, { headers: { [url]: { "content-length": "999999" } } });
  await assert.rejects(fetchCapped({ fetchImpl: declared.fetchImpl, url, maxBytes: 100 }), code("too-large"));
  await assert.rejects(fetchCapped({ fetchImpl: feed({}).fetchImpl, url, maxBytes: 100 }), code("network"));
  await assert.rejects(fetchCapped({ fetchImpl: feed({ [url]: new TypeError("offline") }).fetchImpl, url, maxBytes: 100 }), code("network"));
});

test("an answer that ended up anywhere but GitHub's release hosts over https is refused", async t => {
  const url = `${DOWNLOAD_BASE}/v0.4.0/${MANIFEST_NAME}`;
  const via = to => feed({ [url]: "{}" }, { redirects: { [url]: to } }).fetchImpl;
  for (const to of [
    "https://release-assets.githubusercontent.com/github-production-release-asset/1?x=1",
    "https://objects.githubusercontent.com/github-production-release-asset-2e65be/1",
    url
  ]) assert.equal((await fetchCapped({ fetchImpl: via(to), url, maxBytes: 100 })).length, 2, to);
  for (const to of [
    "https://evil.example/squelch-update.json",
    "http://github.com/Atticus-42/squelch-browser/releases/download/v0.4.0/squelch-update.json",
    "https://github.com.evil.example/x",
    "https://raw.githubusercontent.com/x",
    "http://127.0.0.1:8080/x",
    ""
  ]) await assert.rejects(fetchCapped({ fetchImpl: via(to), url, maxBytes: 100 }), code("redirect"), to);
  // The test feed's own local origin is allowed only when it is passed in (testOverrides does that).
  const local = "http://127.0.0.1:47321/download/v0.4.0/x";
  await assert.rejects(fetchCapped({ fetchImpl: feed({ [local]: "{}" }).fetchImpl, url: local, maxBytes: 100 }), code("redirect"));
  assert.equal((await fetchCapped({ fetchImpl: feed({ [local]: "{}" }).fetchImpl, url: local, maxBytes: 100, allowedOrigins: ["http://127.0.0.1:47321"] })).length, 2);
  // The installer too, and nothing of it stays on disk.
  const dir = tempDir(t);
  const setupUrl = `${DOWNLOAD_BASE}/v0.4.0/setup.exe`;
  const bad = feed({ [setupUrl]: SETUP }, { redirects: { [setupUrl]: "https://evil.example/setup.exe" } }).fetchImpl;
  await assert.rejects(downloadSetup({ fetchImpl: bad, url: setupUrl, dir, name: "a.exe", size: SETUP.length, sha256: sha(SETUP) }), code("redirect"));
  assert.deepEqual(readdirSync(dir), []);
});

test("URLs are built from the version on the project's own release downloads", () => {
  const urls = releaseUrls("0.4.0");
  assert.equal(urls.manifest, "https://github.com/Atticus-42/squelch-browser/releases/download/v0.4.0/squelch-update.json");
  assert.equal(urls.signature, `https://github.com/Atticus-42/squelch-browser/releases/download/v0.4.0/${SIGNATURE_NAME}`);
  assert.equal(urls.setup("Squelch-Browser-Setup-0.4.0.exe"), "https://github.com/Atticus-42/squelch-browser/releases/download/v0.4.0/Squelch-Browser-Setup-0.4.0.exe");
});

test("the installer download is kept only when size and checksum match", async t => {
  const dir = tempDir(t);
  const url = `${DOWNLOAD_BASE}/v0.4.0/setup.exe`;
  const good = { dir, name: "Squelch-Browser-Setup-0.4.0.exe", size: SETUP.length, sha256: sha(SETUP) };
  const saved = await downloadSetup({ fetchImpl: feed({ [url]: SETUP }).fetchImpl, url, ...good });
  assert.equal(saved, join(dir, good.name));
  assert.equal(sha(readFileSync(saved)), sha(SETUP));
  assert.deepEqual(readdirSync(dir), [good.name]);

  // Wrong bytes of the right length: the partial file is deleted, nothing is kept under the name.
  const other = mkdtempSync(join(dir, "x-"));
  const flipped = Buffer.from(SETUP);
  flipped[10] ^= 1;
  await assert.rejects(downloadSetup({ fetchImpl: feed({ [url]: flipped }).fetchImpl, url, ...good, dir: other }), code("hash"));
  assert.deepEqual(readdirSync(other), []);
  // Too short.
  await assert.rejects(downloadSetup({ fetchImpl: feed({ [url]: SETUP.subarray(1) }).fetchImpl, url, ...good, dir: other }), code("size"));
  assert.deepEqual(readdirSync(other), []);
});

test("a download longer than the manifest says is cut off at the cap", async t => {
  const dir = tempDir(t);
  const url = `${DOWNLOAD_BASE}/v0.4.0/setup.exe`;
  let served = 0;
  // An endless body: the download must stop by itself.
  const fetchImpl = async () => ({
    ok: true, status: 200, url, headers: new Headers(),
    body: (async function* () { for (;;) { served += 1000; yield new Uint8Array(1000); } })()
  });
  await assert.rejects(downloadSetup({ fetchImpl, url, dir, name: "a.exe", size: 5000, sha256: "0".repeat(64) }), code("too-large"));
  assert.ok(served <= 6000, `read ${served} bytes`);
  assert.deepEqual(readdirSync(dir), []);
  const declared = feed({ [url]: "x" }, { headers: { [url]: { "content-length": "6000" } } });
  await assert.rejects(downloadSetup({ fetchImpl: declared.fetchImpl, url, dir, name: "a.exe", size: 5000, sha256: "0".repeat(64) }), code("too-large"));
  assert.deepEqual(readdirSync(dir), []);
});

test("only an Inno Setup install updates itself", () => {
  const exe = "C:\\Apps\\Squelch Browser\\Squelch Browser.exe";
  const inno = path => path === "C:\\Apps\\Squelch Browser\\unins000.exe";
  assert.equal(autoInstallSupported({ packaged: true, execPath: exe, exists: inno }), true);
  // The ZIP edition has no uninstaller next to it; a run from source isn't packaged.
  assert.equal(autoInstallSupported({ packaged: true, execPath: exe, exists: () => false }), false);
  assert.equal(autoInstallSupported({ packaged: false, execPath: exe, exists: inno }), false);
});

test("test overrides work only inside the end-to-end environment, and only for local addresses", () => {
  const key = KEY.publicKey;
  assert.deepEqual(testOverrides({ FOX_UPDATE_FEED_BASE: "http://127.0.0.1:5000", FOX_UPDATE_TEST_PUBLIC_KEY: key }), {});
  assert.deepEqual(testOverrides({}), {});
  assert.deepEqual(testOverrides({ FOX_E2E_OUT: "x", FOX_UPDATE_FEED_BASE: "http://127.0.0.1:5000/", FOX_UPDATE_TEST_PUBLIC_KEY: key }), {
    apiUrl: "http://127.0.0.1:5000/latest", downloadBase: "http://127.0.0.1:5000/download", publicKey: key
  });
  for (const base of ["https://evil.example", "http://evil.example:80", "http://127.0.0.1.evil.example:80", "file:///C:/x", "http://127.0.0.1:5000/a?b"]) {
    assert.equal(testOverrides({ FOX_E2E_OUT: "x", FOX_UPDATE_FEED_BASE: base }).apiUrl, undefined, base);
  }
  assert.equal(testOverrides({ FOX_E2E_OUT: "x", FOX_UPDATE_TEST_PUBLIC_KEY: "nonsense" }).publicKey, undefined);
});

/* The staged update */

function updater(t, { dir = tempDir(t), files = releaseFiles(), currentVersion = "0.3.0", clock = { time: 1_000_000 }, publicKey = KEY.publicKey } = {}) {
  const net = feed(files);
  const spawned = [];
  const make = (version = currentVersion) => createReleaseUpdater({
    currentVersion: version, dir, fetchImpl: net.fetchImpl, publicKey, now: () => clock.time,
    spawnImpl: (command, args, options) => { spawned.push({ command, args, options }); return { unref() {} }; }
  });
  return { instance: make(), make, net, spawned, dir, clock };
}

test("a verified release is staged, then installed silently on quit after a fresh hash", async t => {
  const { instance, spawned, dir, net } = updater(t);
  instance.load();
  const result = await instance.prepare("0.4.0");
  assert.equal(result.status, "ready");
  assert.equal(result.readyVersion, "0.4.0");
  assert.deepEqual(readdirSync(dir).sort(), ["Squelch-Browser-Setup-0.4.0.exe", "state.json"]);
  assert.ok(net.calls.every(call => call.options.credentials === "omit"));
  assert.equal(instance.install(), true);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].command, join(dir, "Squelch-Browser-Setup-0.4.0.exe"));
  assert.deepEqual(spawned[0].args, [...INSTALL_ARGS]);
  assert.equal(spawned[0].options.detached, true);
  // Restart to update asks the installer to start Squelch again.
  instance.install({ relaunch: true });
  assert.deepEqual(spawned[1].args, [...INSTALL_ARGS, "/RELAUNCH=1"]);
  // Already staged: nothing is fetched again.
  const before = net.calls.length;
  await instance.prepare("0.4.0");
  assert.equal(net.calls.length, before);
});

test("a staged file that changed on disk is never started", async t => {
  const { instance, spawned, dir } = updater(t);
  instance.load();
  await instance.prepare("0.4.0");
  const file = join(dir, "Squelch-Browser-Setup-0.4.0.exe");
  const changed = Buffer.from(SETUP);
  changed[0] ^= 1;
  writeFileSync(file, changed);
  assert.equal(instance.install(), false);
  assert.equal(spawned.length, 0);
  assert.equal(existsSync(file), false);
  assert.equal(instance.snapshot().ready, false);
});

test("a bad signature, a wrong installer or a failed download stages nothing and waits before retrying", async t => {
  const variants = [
    releaseFiles("0.4.0", { signature: signWith(manifestOf(), OTHER.privateKey) }),
    releaseFiles("0.4.0", { setup: Buffer.concat([SETUP.subarray(1), Buffer.from("!")]) }),
    { ...releaseFiles(), [releaseUrls("0.4.0").setup(setupFileName("0.4.0"))]: new TypeError("offline") },
    {}
  ];
  for (const files of variants) {
    const { instance, spawned, dir, clock, net } = updater(t, { files });
    instance.load();
    const result = await instance.prepare("0.4.0");
    assert.equal(result.status, "error");
    assert.equal(result.ready, false);
    assert.ok(result.error.length > 0);
    assert.deepEqual(readdirSync(dir), ["state.json"]);
    assert.equal(instance.install(), false);
    assert.equal(spawned.length, 0);
    const calls = net.calls.length;
    clock.time += RETRY_AFTER_MS - 1;
    await instance.prepare("0.4.0");
    assert.equal(net.calls.length, calls);
    clock.time += 2;
    await instance.prepare("0.4.0");
    assert.ok(net.calls.length > calls);
  }
});

test("nothing is fetched for a version that isn't newer", async t => {
  const { instance, net } = updater(t, { currentVersion: "0.4.0" });
  instance.load();
  assert.equal((await instance.prepare("0.4.0")).status, "idle");
  assert.equal((await instance.prepare("0.3.0")).status, "idle");
  assert.equal(net.calls.length, 0);
});

test("after the update went in, the staged files are cleaned up", async t => {
  const { instance, make, dir } = updater(t);
  instance.load();
  await instance.prepare("0.4.0");
  instance.install();
  writeFileSync(join(dir, "leftover.partial"), "x");
  const after = make("0.4.0");
  const state = after.load();
  assert.equal(state.ready, false);
  assert.deepEqual(readdirSync(dir), ["state.json"]);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).attempts, {});
});

test("an install that keeps failing is tried twice, then given up for that version", async t => {
  const { instance, make, dir, spawned } = updater(t);
  instance.load();
  await instance.prepare("0.4.0");
  assert.equal(instance.install(), true);
  // Squelch starts again, still 0.3.0: one more try.
  const second = make();
  assert.equal(second.load().ready, true);
  assert.equal(second.install(), true);
  assert.equal(spawned.length, MAX_INSTALL_ATTEMPTS);
  // Still 0.3.0 after the second attempt: the staged file goes and the version falls back to the notice.
  const third = make();
  const state = third.load();
  assert.equal(state.ready, false);
  assert.equal(state.gaveUp, "0.4.0");
  assert.deepEqual(readdirSync(dir), ["state.json"]);
  assert.equal(third.install(), false);
  assert.equal(third.wants("0.4.0"), false);
  assert.equal((await third.prepare("0.4.0")).ready, false);
  assert.equal(spawned.length, MAX_INSTALL_ATTEMPTS);
  // A later release is tried normally.
  assert.equal(third.wants("0.4.1"), true);
});

test("a newer release replaces the staged one, and discard removes it", async t => {
  const files = { ...releaseFiles("0.4.0"), ...releaseFiles("0.4.1") };
  const { instance, dir } = updater(t, { files });
  instance.load();
  await instance.prepare("0.4.0");
  assert.equal(instance.wants("0.4.0"), false);
  assert.equal(instance.wants("0.4.1"), true);
  await instance.prepare("0.4.1");
  assert.equal(instance.snapshot().readyVersion, "0.4.1");
  assert.deepEqual(readdirSync(dir).sort(), ["Squelch-Browser-Setup-0.4.1.exe", "state.json"]);
  instance.discard();
  assert.equal(instance.snapshot().ready, false);
  assert.deepEqual(readdirSync(dir), ["state.json"]);
});

test("damaged or hostile state is ignored", t => {
  const dir = tempDir(t);
  writeFileSync(join(dir, "state.json"), JSON.stringify({ staged: { version: "9.9.9", name: "..\\..\\evil.exe", size: 1, sha256: "0".repeat(64) }, attempts: { x: "y" }, gaveUp: 7 }));
  const instance = createReleaseUpdater({ currentVersion: "0.3.0", dir, fetchImpl: async () => { throw new Error("no"); }, publicKey: KEY.publicKey });
  assert.equal(instance.load().ready, false);
  writeFileSync(join(dir, "state.json"), "{broken");
  assert.equal(instance.load().ready, false);
  // A staged record whose file is missing is dropped.
  writeFileSync(join(dir, "state.json"), JSON.stringify({ staged: { version: "0.4.0", name: setupFileName("0.4.0"), size: 5, sha256: "0".repeat(64) } }));
  assert.equal(instance.load().ready, false);
});

test("the staged file is hashed in chunks", t => {
  const dir = tempDir(t);
  const file = join(dir, "big.bin");
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 17, 7);
  writeFileSync(file, bytes);
  assert.equal(hashFileSync(file), sha(bytes));
});

test("a staged record somebody edited is not believed: the signature is checked again before starting", async t => {
  const { instance, make, spawned, dir } = updater(t);
  instance.load();
  await instance.prepare("0.4.0");
  // Another program swaps the installer and rewrites the record to match its checksum.
  const evil = Buffer.from("MZ something else entirely");
  const file = join(dir, "Squelch-Browser-Setup-0.4.0.exe");
  writeFileSync(file, evil);
  const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
  writeFileSync(join(dir, "state.json"), JSON.stringify({ ...state, staged: { ...state.staged, size: evil.length, sha256: sha(evil) } }));
  const next = make();
  assert.equal(next.load().ready, false);
  assert.equal(next.install(), false);
  assert.equal(existsSync(file), false);
  // The same swap while Squelch runs (the record in memory is still the signed one) fails on the hash.
  await next.prepare("0.4.0");
  writeFileSync(file, evil);
  assert.equal(next.stagedIntact(), false);
  assert.equal(next.install({ relaunch: true }), false);
  assert.equal(spawned.length, 0);
});

test("with nothing to remember, no updates folder is made", t => {
  const dir = join(tempDir(t), "updates");
  const instance = createReleaseUpdater({ currentVersion: "0.3.0", dir, fetchImpl: async () => { throw new Error("no"); }, publicKey: KEY.publicKey });
  assert.equal(instance.load().ready, false);
  assert.equal(existsSync(dir), false);
});

/* The check and the update together */

const apiAnswer = version => ({ ok: true, status: 200, text: async () => JSON.stringify({ tag_name: `v${version}`, html_url: `${RELEASES_PAGE}/tag/v${version}`, draft: false, prerelease: false }) });

function updates(t, { child = () => ({ unref() {} }), mode = "auto", supported = true, latest = "0.4.0", files = releaseFiles(latest), currentVersion = "0.3.0", dir = join(tempDir(t), "updates"), shown = true } = {}) {
  const net = feed(files);
  const calls = [];
  const state = { mode, latest, shown };
  const clock = { time: 1_000_000 };
  const spawned = [];
  const toasts = [];
  let stored = null;
  const make = (version = currentVersion) => createReleaseUpdates({
    currentVersion: version, dir, publicKey: KEY.publicKey, supported, getMode: () => state.mode, now: () => clock.time,
    store: { read: async () => stored, write: async value => { stored = value; } },
    fetchImpl: async (url, options) => {
      calls.push(url);
      return url === RELEASES_API ? apiAnswer(state.latest) : net.fetchImpl(url, options);
    },
    spawnImpl: (command, args) => { spawned.push({ command, args }); return child(); },
    onAvailable: release => { if (state.shown) toasts.push(`available ${release.version}`); return state.shown; },
    onReady: ({ version }) => { if (state.shown) toasts.push(`ready ${version}`); return state.shown; }
  });
  const downloads = () => calls.filter(url => url !== RELEASES_API);
  return { instance: make(), make, state, clock, calls, downloads, spawned, toasts, dir };
}

test("automatic mode on an installed Squelch: checked, downloaded, verified, announced as ready, installed on quit", async t => {
  const { instance, downloads, spawned, toasts, dir } = updates(t);
  assert.equal((await instance.load()).autoInstall, true);
  const result = await instance.tick();
  assert.equal(result.status, "ready");
  assert.equal(result.ready, true);
  assert.equal(result.readyVersion, "0.4.0");
  // One toast, and it is the "ready" one: "is available" would only repeat it.
  assert.deepEqual(toasts, ["ready 0.4.0"]);
  assert.equal(downloads().length, 3);
  assert.ok(downloads().every(url => url.startsWith(`${DOWNLOAD_BASE}/v0.4.0/`)));
  // Later ticks neither download nor announce again.
  await instance.tick();
  assert.equal(downloads().length, 3);
  assert.deepEqual(toasts, ["ready 0.4.0"]);
  assert.equal(instance.install(), true);
  assert.equal(spawned[0].command, join(dir, "Squelch-Browser-Setup-0.4.0.exe"));
  assert.deepEqual(spawned[0].args, [...INSTALL_ARGS]);
});

test("an installer that fails to start after spawn() returned doesn't throw while Squelch quits", async t => {
  const children = [];
  const { instance } = updates(t, { child: () => { const emitter = new EventEmitter(); emitter.unref = () => {}; children.push(emitter); return emitter; } });
  await instance.load();
  await instance.tick();
  assert.equal(instance.install(), true);
  // Node reports EACCES or a blocked file this way, later; with no listener it would be thrown.
  assert.doesNotThrow(() => children[0].emit("error", Object.assign(new Error("spawn EACCES"), { code: "EACCES" })));
});

test("the ZIP edition and runs from source never download or install, whatever the mode", async t => {
  const { instance, downloads, spawned, toasts, dir } = updates(t, { supported: false });
  const loaded = await instance.load();
  assert.equal(loaded.autoInstall, false);
  assert.match(loaded.note, /installer/u);
  const result = await instance.tick();
  assert.equal(result.status, "available");
  assert.equal(result.ready, false);
  assert.deepEqual(toasts, ["available 0.4.0"]);
  await instance.check();
  await instance.settled();
  instance.modeChanged();
  await instance.settled();
  assert.deepEqual(downloads(), []);
  assert.equal(instance.install(), false);
  assert.equal(instance.install({ relaunch: true }), false);
  assert.equal(spawned.length, 0);
  assert.equal(existsSync(dir), false);
});

test("notify mode tells and never downloads; off asks nothing at all", async t => {
  const notify = updates(t, { mode: "notify" });
  await notify.instance.load();
  assert.equal((await notify.instance.tick()).status, "available");
  await notify.instance.check();
  await notify.instance.settled();
  assert.deepEqual(notify.downloads(), []);
  assert.deepEqual(notify.toasts, ["available 0.4.0"]);
  assert.equal(notify.instance.snapshot().note, "");
  assert.equal(notify.instance.install(), false);

  const off = updates(t, { mode: "off" });
  await off.instance.load();
  assert.equal((await off.instance.tick()).status, "off");
  assert.deepEqual(off.calls, []);
  // "Check for updates" still looks once, and still downloads nothing.
  assert.equal((await off.instance.check()).status, "available");
  await off.instance.settled();
  assert.deepEqual(off.calls, [RELEASES_API]);
  assert.equal(off.spawned.length, 0);
});

test("when the update can't be verified, nothing is staged and the person is told the version exists", async t => {
  const manifest = manifestOf("0.4.0");
  const { instance, toasts, spawned, clock, downloads } = updates(t, { files: releaseFiles("0.4.0", { manifest, signature: signWith(manifest, OTHER.privateKey) }) });
  await instance.load();
  const result = await instance.tick();
  assert.equal(result.status, "available");
  assert.equal(result.ready, false);
  assert.match(result.updateError, /signature/u);
  assert.deepEqual(toasts, ["available 0.4.0"]);
  assert.equal(instance.install(), false);
  assert.equal(spawned.length, 0);
  // The next ticks wait out the retry delay; Check for updates tries at once.
  const before = downloads().length;
  clock.time += 60 * 60 * 1000;
  await instance.tick();
  assert.equal(downloads().length, before);
  await instance.check();
  await instance.settled();
  assert.ok(downloads().length > before);
  assert.deepEqual(toasts, ["available 0.4.0"]);
});

test("after two installs that didn't take, the version falls back to the notice and Settings says so", async t => {
  const { instance, make, toasts, spawned } = updates(t);
  await instance.load();
  await instance.tick();
  assert.equal(instance.install(), true);
  const second = make();
  assert.equal((await second.load()).ready, true);
  assert.equal(second.install({ relaunch: true }), true);
  assert.deepEqual(spawned[1].args, [...INSTALL_ARGS, "/RELAUNCH=1"]);
  const third = make();
  const loaded = await third.load();
  assert.equal(loaded.ready, false);
  assert.equal(loaded.installFailed, true);
  assert.equal(loaded.status, "available");
  toasts.length = 0;
  await third.tick();
  assert.deepEqual(toasts, ["available 0.4.0"]);
  assert.equal(third.install(), false);
  assert.equal(spawned.length, MAX_INSTALL_ATTEMPTS);
});

test("after the update went in, the new version starts clean", async t => {
  const { instance, make, dir, state } = updates(t);
  await instance.load();
  await instance.tick();
  instance.install();
  const updated = make("0.4.0");
  const loaded = await updated.load();
  assert.equal(loaded.ready, false);
  assert.equal(loaded.installFailed, false);
  assert.equal(loaded.latest, null);
  assert.deepEqual(readdirSync(dir), ["state.json"]);
  state.latest = "0.4.0";
  assert.equal((await updated.tick()).status, "current");
});

test("switching automatic updates off drops the staged installer; switching on fetches it", async t => {
  const { instance, state, dir, downloads } = updates(t);
  await instance.load();
  await instance.tick();
  state.mode = "notify";
  instance.modeChanged();
  assert.equal(instance.snapshot().ready, false);
  assert.equal(instance.snapshot().status, "available");
  assert.deepEqual(readdirSync(dir), ["state.json"]);
  assert.equal(instance.install(), false);
  const before = downloads().length;
  state.mode = "auto";
  instance.modeChanged();
  assert.equal(instance.snapshot().status, "downloading");
  await instance.settled();
  assert.equal(instance.snapshot().ready, true);
  assert.equal(downloads().length, before + 3);
  // Even before modeChanged() has run, a staged file is never started outside "auto".
  state.mode = "off";
  assert.equal(instance.install(), false);
});

test("a ready toast that had no window is shown on a later tick", async t => {
  const { instance, state, toasts } = updates(t, { shown: false });
  await instance.load();
  assert.equal((await instance.tick()).ready, true);
  assert.deepEqual(toasts, []);
  state.shown = true;
  await instance.tick();
  await instance.tick();
  assert.deepEqual(toasts, ["ready 0.4.0"]);
});

/* What happens at quit (the Electron wiring in features/release-updates-ui.mjs follows this) */

function fakeTimers() {
  const timers = new Set();
  return {
    setTimer: (run, ms) => { const timer = { run, ms }; timers.add(timer); return timer; },
    clearTimer: timer => timers.delete(timer),
    fire: () => { for (const timer of [...timers]) { timers.delete(timer); timer.run(); } },
    pending: () => timers.size
  };
}

test("a plain close installs without starting Squelch again; Restart to update starts it again", () => {
  const plain = createQuitPlan(fakeTimers());
  assert.deepEqual(plain.atQuit(), { install: true, relaunch: false });
  const timers = fakeTimers();
  const restart = createQuitPlan(timers);
  restart.restartRequested();
  assert.deepEqual(restart.atQuit(), { install: true, relaunch: true });
  // Once the quit went through, the cancel timer has nothing left to do.
  assert.equal(timers.pending(), 0);
});

test("a Restart to update whose quit was cancelled doesn't relaunch at a later, ordinary close", () => {
  const timers = fakeTimers();
  const plan = createQuitPlan(timers);
  plan.restartRequested();
  assert.equal(timers.pending(), 1);
  // A page's "Leave site?" or anything else kept Squelch open: no will-quit before the timer.
  timers.fire();
  assert.deepEqual(plan.atQuit(), { install: true, relaunch: false });
});

test("Windows shutting down or logging off never starts the installer; the next close does", () => {
  const plan = createQuitPlan(fakeTimers());
  plan.restartRequested();
  plan.sessionEnding();
  assert.deepEqual(plan.atQuit(), { install: false, relaunch: false });
  // The staged update waits for the next run of Squelch.
  assert.deepEqual(createQuitPlan(fakeTimers()).atQuit(), { install: true, relaunch: false });
});
