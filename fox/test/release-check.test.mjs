import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CHECK_INTERVAL_MS, RELEASES_API, RELEASES_PAGE, compareVersions, createJsonFileStore, createReleaseChecker, fetchLatestRelease,
  isNewerVersion, parseVersion, releaseFromApi, releaseModeOf
} from "../release-check.mjs";

const HOUR = 60 * 60 * 1000;
const release = (tag, extra = {}) => ({ tag_name: tag, html_url: `${RELEASES_PAGE}/tag/${tag}`, draft: false, prerelease: false, ...extra });
const answer = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });

// A fetch that answers from a queue and records what it was asked.
function fakeFetch(...answers) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetchImpl, calls };
}
const memoryStore = (initial = null) => {
  let value = initial;
  return { read: async () => value, write: async next => { value = next; }, peek: () => value };
};
function checker({ answers = [answer(release("v0.2.0"))], mode = "notify", version = "0.1.0", store = memoryStore(), clock = { time: 1_000_000 }, offers = [], shown = true } = {}) {
  const net = fakeFetch(...answers);
  const state = { mode };
  const instance = createReleaseChecker({
    currentVersion: version, fetchImpl: net.fetchImpl, getMode: () => state.mode, store, now: () => clock.time,
    onAvailable: found => { offers.push(found.version); return shown; }
  });
  return { instance, net, state, store, clock, offers };
}

test("the mode defaults to automatic updates and ignores unknown values", () => {
  assert.equal(releaseModeOf({}), "auto");
  assert.equal(releaseModeOf({ updates: { mode: "off" } }), "off");
  assert.equal(releaseModeOf({ updates: { mode: "notify" } }), "notify");
  assert.equal(releaseModeOf({ updates: { mode: "auto" } }), "auto");
  // The private edition's other mode means nothing here.
  assert.equal(releaseModeOf({ updates: { mode: "ask" } }), "auto");
});

test("versions compare by semver precedence", () => {
  assert.deepEqual(parseVersion("v1.2.3-beta.1"), { core: [1, 2, 3], pre: ["beta", "1"] });
  assert.equal(parseVersion("1.2"), null);
  assert.equal(parseVersion("latest"), null);
  assert.equal(compareVersions("0.2.0", "0.1.0"), 1);
  assert.equal(compareVersions("v0.1.0", "0.1.0"), 0);
  assert.equal(compareVersions("0.1.9", "0.1.10"), -1);
  assert.equal(compareVersions("1.0.0", "0.99.99"), 1);
  assert.equal(compareVersions("1.0.0", "1.0.0-rc.1"), 1);
  assert.equal(compareVersions("1.0.0-rc.1", "1.0.0-beta.9"), 1);
  assert.equal(compareVersions("1.0.0-beta.2", "1.0.0-beta.10"), -1);
  assert.equal(compareVersions("1.0.0-beta", "1.0.0-beta.1"), -1);
  assert.equal(compareVersions("1.0.0-1", "1.0.0-alpha"), -1);
  assert.equal(compareVersions("1.0.0+build.5", "1.0.0"), 0);
  assert.equal(compareVersions("nonsense", "1.0.0"), null);
  assert.equal(isNewerVersion("0.2.0", "0.1.0"), true);
  assert.equal(isNewerVersion("0.1.0", "0.1.0"), false);
  assert.equal(isNewerVersion("0.0.9", "0.1.0"), false);
  assert.equal(isNewerVersion("garbage", "0.1.0"), false);
  assert.equal(isNewerVersion("0.2.0", "garbage"), false);
});

test("a release document is reduced to a version and a page on the project's own releases", () => {
  assert.deepEqual(releaseFromApi(release("v0.2.0")), { version: "0.2.0", url: `${RELEASES_PAGE}/tag/v0.2.0` });
  // A link pointing anywhere else is replaced by the tag's own page.
  assert.deepEqual(releaseFromApi(release("v0.2.0", { html_url: "https://evil.example/download.exe" })), { version: "0.2.0", url: `${RELEASES_PAGE}/tag/v0.2.0` });
  assert.equal(releaseFromApi(release("v0.2.0", { draft: true })), null);
  assert.equal(releaseFromApi(release("v0.2.0", { prerelease: true })), null);
  assert.equal(releaseFromApi(release("nightly")), null);
  assert.equal(releaseFromApi(null), null);
  assert.equal(releaseFromApi("text"), null);
});

test("the request is one unauthenticated GET with nothing identifying", async () => {
  const net = fakeFetch(answer(release("v0.2.0")));
  const found = await fetchLatestRelease({ fetchImpl: net.fetchImpl });
  assert.equal(found.release.version, "0.2.0");
  assert.equal(net.calls.length, 1);
  assert.equal(net.calls[0].url, RELEASES_API);
  const { headers, credentials, method, body } = net.calls[0].options;
  assert.deepEqual(Object.keys(headers), ["Accept"]);
  assert.equal(credentials, "omit");
  assert.equal(method, undefined);
  assert.equal(body, undefined);
  assert.ok(net.calls[0].options.signal instanceof AbortSignal);
});

test("errors become short readable messages", async () => {
  const run = (...answers) => fetchLatestRelease({ fetchImpl: fakeFetch(...answers).fetchImpl });
  await assert.rejects(run(new TypeError("fetch failed")), /Couldn't reach GitHub/u);
  await assert.rejects(run(Object.assign(new Error("slow"), { name: "TimeoutError" })), /in time/u);
  await assert.rejects(run(answer({}, 500)), /status 500/u);
  await assert.rejects(run(answer({}, 403)), /limiting/u);
  await assert.rejects(run(answer({}, 429)), /limiting/u);
  await assert.rejects(run(answer("<html>not json")), /couldn't be read/u);
  await assert.rejects(run(answer({ tag_name: "weekly" })), /release version/u);
  await assert.rejects(run(answer("x".repeat(1_000_001))), /couldn't be read/u);
  // No release published yet is not a failure; neither is a draft or pre-release being the newest.
  assert.deepEqual(await run(answer({}, 404)), { release: null });
  assert.deepEqual(await run(answer(release("v1.0.0-rc.1", { prerelease: true }))), { release: null });
});

test("a newer release is announced once, with its page for Download", async () => {
  const { instance, offers, net } = checker();
  const result = await instance.check();
  assert.equal(result.status, "available");
  assert.deepEqual(result.latest, { version: "0.2.0", url: `${RELEASES_PAGE}/tag/v0.2.0` });
  assert.equal(result.currentVersion, "0.1.0");
  assert.deepEqual(offers, ["0.2.0"]);
  assert.equal(instance.releaseUrl(), `${RELEASES_PAGE}/tag/v0.2.0`);
  // Checking again (or on another day) doesn't announce the same version twice.
  await instance.check({ manual: true });
  await instance.check();
  assert.deepEqual(offers, ["0.2.0"]);
  assert.equal(net.calls.length, 3);
});

test("the same or an older release is just 'current'", async () => {
  for (const tag of ["v0.1.0", "v0.0.9"]) {
    const { instance, offers } = checker({ answers: [answer(release(tag))] });
    const result = await instance.check();
    assert.equal(result.status, "current");
    assert.equal(result.latest, null);
    assert.deepEqual(offers, []);
    assert.equal(instance.releaseUrl(), RELEASES_PAGE);
  }
  const { instance } = checker({ answers: [answer({}, 404)] });
  assert.equal((await instance.check()).status, "current");
});

test("a scheduled check runs at most once a day, even across restarts", async () => {
  const { instance, net, clock, store } = checker({ answers: [answer(release("v0.1.0"))] });
  await instance.load();
  await instance.checkIfDue();
  assert.equal(net.calls.length, 1);
  clock.time += 23 * HOUR;
  await instance.checkIfDue();
  assert.equal(net.calls.length, 1);
  // A fresh start (new object, same saved file) knows the last check too.
  const restarted = createReleaseChecker({ currentVersion: "0.1.0", fetchImpl: net.fetchImpl, getMode: () => "notify", store, now: () => clock.time });
  await restarted.load();
  await restarted.checkIfDue();
  assert.equal(net.calls.length, 1);
  clock.time += HOUR + 1;
  await restarted.checkIfDue();
  assert.equal(net.calls.length, 2);
  assert.equal(CHECK_INTERVAL_MS, 24 * HOUR);
});

test("a failed check also waits a day, and a clock set backwards doesn't block checks", async () => {
  const { instance, net, clock } = checker({ answers: [new TypeError("offline"), answer(release("v0.2.0"))] });
  await instance.load();
  const failed = await instance.checkIfDue();
  assert.equal(failed.status, "error");
  assert.match(failed.error, /Couldn't reach GitHub/u);
  clock.time += 2 * HOUR;
  await instance.checkIfDue();
  assert.equal(net.calls.length, 1);
  clock.time -= 5 * 24 * HOUR;
  await instance.checkIfDue();
  assert.equal(net.calls.length, 2);
});

test("'Check for updates' always asks, whatever the mode or the last check", async () => {
  const { instance, net, state } = checker({ mode: "off" });
  await instance.load();
  assert.equal(instance.snapshot().status, "off");
  await instance.checkIfDue();
  assert.equal(net.calls.length, 0);
  assert.equal(instance.snapshot().status, "off");
  const first = await instance.check({ manual: true });
  assert.equal(first.status, "available");
  await instance.check({ manual: true });
  assert.equal(net.calls.length, 2);
  // Back to notify: the daily limit counts from that manual check.
  state.mode = "notify";
  await instance.checkIfDue();
  assert.equal(net.calls.length, 2);
});

test("a manual check shows the result in settings and doesn't add a toast on top", async () => {
  const { instance, offers } = checker();
  await instance.check({ manual: true });
  assert.deepEqual(offers, []);
  // It counts as told, so the scheduled check doesn't repeat it either.
  await instance.check();
  assert.deepEqual(offers, []);
});

test("offline: the error is reported, the earlier answer is kept, and nothing throws", async () => {
  const { instance, clock } = checker({ answers: [answer(release("v0.2.0")), new TypeError("offline")] });
  await instance.check();
  clock.time += 25 * HOUR;
  const result = await instance.check();
  assert.equal(result.status, "error");
  assert.equal(result.checkedAt, clock.time);
  // Still known to be newer, so settings can keep offering the download.
  assert.equal(result.latest.version, "0.2.0");
  assert.equal(instance.isBusy(), false);
});

test("an announcement with no window to show it is retried without asking GitHub again", async () => {
  const shownTo = { ok: false };
  const offers = [];
  const net = fakeFetch(answer(release("v0.2.0")));
  const instance = createReleaseChecker({
    currentVersion: "0.1.0", fetchImpl: net.fetchImpl, getMode: () => "notify", store: memoryStore(), now: () => 5000,
    onAvailable: found => { offers.push(found.version); return shownTo.ok; }
  });
  await instance.checkIfDue();
  assert.deepEqual(offers, ["0.2.0"]);
  await instance.checkIfDue();
  assert.deepEqual(offers, ["0.2.0", "0.2.0"]);
  shownTo.ok = true;
  await instance.checkIfDue();
  await instance.checkIfDue();
  assert.deepEqual(offers, ["0.2.0", "0.2.0", "0.2.0"]);
  assert.equal(net.calls.length, 1);
});

test("overlapping checks share one request", async () => {
  const { instance, net } = checker();
  const [a, b] = await Promise.all([instance.check(), instance.check({ manual: true })]);
  assert.equal(net.calls.length, 1);
  assert.equal(a.status, b.status);
});

test("saved state is restored, and checked against the version now running", async () => {
  const saved = { checkedAt: 1000, latest: { version: "0.2.0", url: `${RELEASES_PAGE}/tag/v0.2.0` }, notified: "0.2.0" };
  const older = checker({ store: memoryStore(saved) });
  await older.instance.load();
  assert.equal(older.instance.snapshot().status, "available");
  await older.instance.checkIfDue();
  assert.deepEqual(older.offers, []);
  // After updating to 0.2.0 the saved answer is no longer news.
  const updated = checker({ store: memoryStore(saved), version: "0.2.0" });
  await updated.instance.load();
  assert.equal(updated.instance.snapshot().status, "current");
  assert.equal(updated.instance.snapshot().latest, null);
  // Damaged or hostile saved data is ignored.
  const damaged = checker({ store: memoryStore({ checkedAt: "soon", latest: { version: "x", url: "https://evil.example" }, notified: 5 }) });
  await damaged.instance.load();
  assert.equal(damaged.instance.snapshot().status, "idle");
  assert.equal(damaged.instance.snapshot().checkedAt, null);
});

test("checks save what they learned, and a failing disk doesn't break them", async () => {
  const store = memoryStore();
  const { instance } = checker({ store });
  await instance.check();
  assert.deepEqual(store.peek(), { checkedAt: 1_000_000, latest: { version: "0.2.0", url: `${RELEASES_PAGE}/tag/v0.2.0` }, notified: "0.2.0" });
  const broken = checker({ store: { read: async () => null, write: async () => { throw new Error("disk full"); } } });
  assert.equal((await broken.instance.check()).status, "available");
});

test("the snapshot carries what the settings page needs", async () => {
  const seen = [];
  const net = fakeFetch(answer(release("v0.2.0")));
  const instance = createReleaseChecker({ currentVersion: "0.1.0", fetchImpl: net.fetchImpl, getMode: () => "notify", store: memoryStore(), now: () => 7, onChange: snapshot => seen.push(snapshot.status) });
  await instance.check();
  assert.deepEqual(seen, ["checking", "available"]);
  const snapshot = instance.snapshot();
  assert.equal(snapshot.available, true);
  assert.equal(snapshot.ready, false);
  assert.deepEqual(snapshot.notes, []);
  assert.equal(snapshot.mode, "notify");
});

test("the file store survives a missing or damaged file", async t => {
  const dir = await mkdtemp(join(tmpdir(), "squelch-release-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "nested", "release-check.json");
  const store = createJsonFileStore(file);
  assert.equal(await store.read(), null);
  await store.write({ checkedAt: 1 });
  assert.deepEqual(await store.read(), { checkedAt: 1 });
  assert.equal(await readFile(`${file}.tmp`, "utf8").catch(() => null), null);
  await writeFile(file, "{broken");
  assert.equal(await store.read(), null);
  await writeFile(file, "42");
  assert.equal(await store.read(), null);
});
