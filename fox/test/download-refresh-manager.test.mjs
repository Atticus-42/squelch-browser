import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

import { createDownloadManager, PRIVATE_PARTITION } from "../downloads.mjs";
import { listenLocal } from "./listen-helper.mjs";

const BODY = randomBytes(3 * 1024 * 1024 + 99);
const FIRST_CHUNK = 700_000;

// The old link gives a first chunk and then refuses everything (expired); the new one serves the file.
async function servers(t, { newEtag = "\"v1\"" } = {}) {
  let oldRequests = 0;
  const handler = isOld => (request, response) => {
    const match = /bytes=(\d+)-(\d*)/u.exec(request.headers.range ?? "");
    const headers = { "Content-Type": "application/octet-stream", ETag: isOld ? "\"v1\"" : newEtag };
    if (isOld && oldRequests++ > 0) {
      response.writeHead(403);
      return response.end("expired");
    }
    const staleValidator = request.headers["if-range"] && request.headers["if-range"] !== headers.ETag;
    if (!match || staleValidator) {
      response.writeHead(200, { ...headers, "Content-Length": BODY.length });
      return response.end(BODY);
    }
    const start = Number(match[1]);
    const end = isOld ? start + FIRST_CHUNK - 1 : match[2] ? Number(match[2]) : BODY.length - 1;
    response.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${isOld ? BODY.length - 1 : end}/${BODY.length}`, "Content-Length": end - start + 1 });
    response.end(BODY.subarray(start, end + 1));
  };
  const old = createServer(handler(true));
  const fresh = createServer(handler(false));
  await Promise.all([listenLocal(old), listenLocal(fresh)]);
  t.after(() => Promise.all([new Promise(resolve => old.close(resolve)), new Promise(resolve => fresh.close(resolve))]));
  return { oldUrl: `http://127.0.0.1:${old.address().port}/f/data.bin`, newUrl: `http://127.0.0.1:${fresh.address().port}/f/data.bin?token=2` };
}

async function manager(t, { persisted = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "squelch-refresh-"));
  const stateFile = persisted ? join(dir, "downloads.json") : null;
  const notices = [];
  let time = 1_000_000;
  const downloads = createDownloadManager({ downloadsDir: dir, stateFile, exists: existsSync, now: () => time, onNotice: message => notices.push(message), options: { connections: 4 } });
  t.after(async () => { downloads.flush(); await rm(dir, { recursive: true, force: true }); });
  const wait = async (check, ms = 15_000) => {
    const started = Date.now();
    while (Date.now() - started < ms) {
      const value = check();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return null;
  };
  return { downloads, stateFile, notices, wait, advance: ms => { time += ms; } };
}

test("an expired link is marked, then a matching new download supplies the address and resumes", async t => {
  const { oldUrl, newUrl } = await servers(t);
  const { downloads, wait } = await manager(t);
  const added = downloads.add({ url: oldUrl });
  const expired = await wait(() => downloads.list().find(item => item.id === added.id && item.state === "failed"));
  assert.ok(expired, "the first link fails");
  assert.equal(expired.expired, true);
  assert.equal(expired.httpStatus, 403);
  assert.ok(expired.received > 0 && expired.received < BODY.length, `partial bytes kept: ${expired.received}`);
  assert.equal(downloads.catchRefresh({ url: newUrl, fileName: "data.bin" }), null, "not armed yet");
  assert.ok(downloads.armRefresh(added.id).waitingForAddress);
  assert.equal(downloads.catchRefresh({ url: newUrl, fileName: "unrelated.zip", total: 12 }), null, "nothing matches, nothing taken");
  const caught = downloads.catchRefresh({ url: newUrl, fileName: "Data.bin", total: BODY.length });
  assert.equal(caught.restarted, false);
  assert.equal(caught.download.id, added.id, "the old record is reused");
  const done = await wait(() => downloads.list().find(item => item.id === added.id && item.state === "completed"));
  assert.ok(done, JSON.stringify(downloads.list()));
  assert.equal(downloads.list().length, 1, "no second download was started");
  assert.ok((await readFile(done.savePath)).equals(BODY));
  assert.equal(done.url, newUrl);
  assert.equal(done.expired, false);
});

test("the catcher expires silently after five minutes and the item can be refreshed again", async t => {
  const { oldUrl, newUrl } = await servers(t);
  const { downloads, wait, advance } = await manager(t);
  const added = downloads.add({ url: oldUrl });
  await wait(() => downloads.list().find(item => item.id === added.id && item.state === "failed"));
  downloads.armRefresh(added.id);
  advance(5 * 60 * 1000 + 1);
  const later = downloads.list().find(item => item.id === added.id);
  assert.equal(later.waitingForAddress, false);
  assert.equal(later.expired, true, "still offers Refresh address");
  assert.equal(downloads.catchRefresh({ url: newUrl, fileName: "data.bin" }), null);
  assert.ok(downloads.armRefresh(added.id), "it can be armed again");
  assert.ok(downloads.catchRefresh({ url: newUrl, fileName: "data.bin" }));
});

test("a different version at the new address restarts the file with a notice", async t => {
  const { oldUrl, newUrl } = await servers(t, { newEtag: "\"v2\"" });
  const { downloads, wait, notices } = await manager(t);
  const added = downloads.add({ url: oldUrl });
  await wait(() => downloads.list().find(item => item.id === added.id && item.state === "failed"));
  downloads.armRefresh(added.id);
  assert.ok(downloads.catchRefresh({ url: newUrl, fileName: "data.bin" }));
  const done = await wait(() => downloads.list().find(item => item.id === added.id && item.state === "completed"));
  assert.ok(done);
  assert.ok((await readFile(done.savePath)).equals(BODY));
  assert.equal(notices.length, 1, JSON.stringify(notices));
});

test("only a link that failed as expired can be armed", async t => {
  const { downloads } = await manager(t);
  assert.equal(downloads.armRefresh("nope"), null);
  const added = downloads.add({ url: "http://127.0.0.1:9/never", held: true });
  assert.equal(downloads.armRefresh(added.id), null);
});

for (const [name, original, incoming] of [
  ["private session", {}, { partition: PRIVATE_PARTITION }],
  ["another workspace", { partition: "persist:fox-ws-one" }, { partition: "persist:fox-ws-two" }],
  ["private flag", {}, { isPrivate: true }],
  ["normal download in the same partition", { partition: PRIVATE_PARTITION, isPrivate: true }, { partition: PRIVATE_PARTITION, isPrivate: false }]
]) {
  test("refresh address rejects a matching file from " + name, async t => {
    const { oldUrl, newUrl } = await servers(t);
    const { downloads, wait } = await manager(t);
    const added = downloads.add({ url: oldUrl, referrer: "https://normal.example/", ...original });
    assert.ok(await wait(() => downloads.list().find(item => item.id === added.id && item.state === "failed")));
    downloads.armRefresh(added.id);
    const before = downloads.list();
    assert.equal(downloads.catchRefresh({ url: newUrl, fileName: "data.bin", referrer: "https://private.example/secret", ...incoming }), null);
    assert.deepEqual(downloads.list(), before, "rejected addresses leave the record and refresh window untouched");
    assert.ok(downloads.catchRefresh({ url: newUrl, fileName: "data.bin", ...original }), "the same session and privacy still match");
    assert.ok(await wait(() => downloads.list().find(item => item.id === added.id && item.state === "completed")));
  });
}

test("a rejected private refresh never reaches persisted download history", async t => {
  const { oldUrl, newUrl } = await servers(t);
  const { downloads, stateFile, wait } = await manager(t, { persisted: true });
  const added = downloads.add({ url: oldUrl, referrer: "https://normal.example/" });
  assert.ok(await wait(() => downloads.list().find(item => item.id === added.id && item.state === "failed")));
  downloads.armRefresh(added.id);
  assert.equal(downloads.catchRefresh({ url: newUrl, fileName: "data.bin", partition: PRIVATE_PARTITION, referrer: "https://private.example/secret" }), null);
  downloads.flush();
  const saved = JSON.parse(await readFile(stateFile, "utf8")).downloads;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].url, oldUrl);
  assert.equal(saved[0].referrer, "https://normal.example/");
  assert.equal(saved[0].private, false);
});
