import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

import { categoryOf, createDownloadManager, isRiskyFile, nameFromUrl, safeFileName, uniqueSavePath } from "../downloads.mjs";
import { listenLocal } from "./listen-helper.mjs";

const BODY = randomBytes(3 * 1024 * 1024 + 77);

async function fileServer(t, { delayMs = 0 } = {}) {
  const httpServer = createServer((request, response) => {
    const send = () => {
      if (request.url.startsWith("/page")) {
        response.writeHead(200, { "Content-Type": "text/html" });
        response.end("<html>login required</html>");
        return;
      }
      const match = /bytes=(\d+)-(\d*)/u.exec(request.headers.range ?? "");
      const headers = { "Content-Type": "application/zip", ETag: '"z1"' };
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Number(match[2]) : BODY.length - 1;
        response.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${BODY.length}`, "Content-Length": end - start + 1 });
        response.end(BODY.subarray(start, end + 1));
      } else {
        response.writeHead(200, { ...headers, "Content-Length": BODY.length });
        response.end(BODY);
      }
    };
    setTimeout(send, delayMs);
  });
  await listenLocal(httpServer);
  t.after(() => new Promise(resolve => httpServer.close(resolve)));
  return `http://127.0.0.1:${httpServer.address().port}`;
}

async function workdir(t) {
  const dir = await mkdtemp(join(tmpdir(), "fox-dl-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function waitFor(manager, predicate, timeout = 10_000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      const match = manager.list().find(predicate);
      if (match) return resolve(match);
      if (Date.now() - started > timeout) return reject(new Error(`timed out: ${JSON.stringify(manager.list().map(item => [item.state, item.error]))}`));
      setTimeout(check, 25);
    };
    check();
  });
}

test("makes download names safe and categorises them", () => {
  assert.equal(safeFileName("..\\..\\evil.txt"), "evil.txt");
  assert.equal(safeFileName("re:port?.pdf"), "re_port_.pdf");
  assert.equal(safeFileName("CON.txt"), "_CON.txt");
  assert.equal(safeFileName(""), "download");
  assert.equal(isRiskyFile("setup.EXE"), true);
  assert.equal(categoryOf("movie.MKV"), "Videos");
  assert.equal(categoryOf("notes.unknown"), "Other");
  assert.equal(nameFromUrl("https://cdn.example/files/Fox%20Guide.pdf?x=1"), "Fox Guide.pdf");
  assert.equal(nameFromUrl("https://cdn.example/get", "", "application/pdf"), "get.pdf");
  assert.equal(nameFromUrl("https://cdn.example/", "", "application/pdf"), "download.pdf");
  const taken = new Set([join("D", "report.pdf"), join("D", "report (1).pdf")]);
  assert.equal(uniqueSavePath("D", "report.pdf", path => taken.has(path)), join("D", "report (2).pdf"));
});

test("downloads added URLs, respecting the simultaneous limit and sorting into type folders", async t => {
  const base = await fileServer(t, { delayMs: 50 });
  const dir = await workdir(t);
  const finished = [];
  let maxActive = 0;
  const manager = createDownloadManager({
    downloadsDir: dir, exists: existsSync, options: { maxConcurrent: 1, sortByType: true, connections: 4 },
    onChange: list => { maxActive = Math.max(maxActive, list.filter(item => ["starting", "downloading"].includes(item.state)).length); },
    onDone: item => finished.push(item.fileName)
  });
  assert.equal(manager.add({ url: "javascript:alert(1)" }), null);
  manager.add({ url: `${base}/a/archive.zip` });
  manager.add({ url: `${base}/b/archive.zip` });
  await waitFor(manager, item => item.fileName === "archive (1).zip" && item.state === "completed");
  assert.equal(maxActive, 1, "only one ran at a time");
  // "Done" follows marking the file as downloaded, which Windows' virus scan can slow by a few seconds.
  for (let waited = 0; finished.length < 2 && waited < 15_000; waited += 50) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(finished.sort(), ["archive (1).zip", "archive.zip"]);
  assert.ok((await readFile(join(dir, "Compressed", "archive.zip"))).equals(BODY));
});

test("site folder rules win over type folders, and held downloads wait for the queue to start", async t => {
  const base = await fileServer(t);
  const dir = await workdir(t);
  const manager = createDownloadManager({
    downloadsDir: dir, exists: existsSync,
    options: { sortByType: true, siteFolders: [{ site: "127.0.0.1", folder: join(dir, "FromLocal") }] }
  });
  manager.add({ url: `${base}/later.zip`, held: true });
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(manager.list()[0].state, "queued");
  manager.startQueue();
  await waitFor(manager, item => item.state === "completed");
  assert.ok(existsSync(join(dir, "FromLocal", "later.zip")));
});

test("pauses, persists, and resumes after a restart", async t => {
  const base = await fileServer(t);
  const dir = await workdir(t);
  const stateFile = join(dir, "downloads.json");
  const first = createDownloadManager({ downloadsDir: dir, exists: existsSync, stateFile, options: { speedLimit: 512 * 1024, connections: 2 } });
  const added = first.add({ url: `${base}/big.zip` });
  await waitFor(first, item => item.state === "downloading" && item.received > 200_000);
  first.act(added.id, "pause");
  await waitFor(first, item => item.state === "paused");
  first.flush();
  const pausedAt = first.list()[0].received;
  assert.ok(pausedAt > 0 && pausedAt < BODY.length);

  const second = createDownloadManager({ downloadsDir: dir, exists: existsSync, stateFile });
  second.load();
  assert.equal(second.list()[0].state, "paused");
  second.act(added.id, "resume");
  await waitFor(second, item => item.state === "completed");
  assert.ok((await readFile(join(dir, "big.zip"))).equals(BODY));
});

function fakeItem(url, { total = BODY.length, mime = "application/zip", name = "archive.zip" } = {}) {
  const handlers = new Map();
  return {
    paused: false, cancelled: false, savePath: "",
    getURL: () => url, getTotalBytes: () => total, getMimeType: () => mime, getFilename: () => name, getState: () => "progressing",
    getReceivedBytes: () => 0, isPaused() { return this.paused; }, canResume: () => true,
    setSavePath(path) { this.savePath = path; }, pause() { this.paused = true; }, resume() { this.paused = false; }, cancel() { this.cancelled = true; },
    on(event, handler) { handlers.set(event, handler); }, once(event, handler) { handlers.set(event, handler); }
  };
}

test("takes over Chromium downloads only when a fresh request returns the same file", async t => {
  const base = await fileServer(t);
  const dir = await workdir(t);
  const manager = createDownloadManager({ downloadsDir: dir, exists: existsSync });

  const matching = await manager.takeOver(fakeItem(`${base}/take.zip`, { name: "take.zip" }), { url: `${base}/take.zip` });
  assert.ok(matching, "same size and type: Squelch takes over");
  await waitFor(manager, item => item.fileName === "take.zip" && item.state === "completed");

  assert.equal(await manager.takeOver(fakeItem(`${base}/other.zip`, { total: 999 }), { url: `${base}/other.zip` }), false, "different size");
  assert.equal(await manager.takeOver(fakeItem(`${base}/page`, { total: 0 }), { url: `${base}/page` }), false, "page instead of the file");
});

test("every file Squelch writes from the web gets Windows' Mark of the Web", async t => {
  const base = await fileServer(t);
  const dir = await workdir(t);
  const marked = [];
  const manager = createDownloadManager({
    downloadsDir: dir, exists: existsSync, markFile: async (path, details) => { marked.push({ path, ...details }); return true; }
  });
  // Squelch's own download engine.
  manager.add({ url: `${base}/setup.zip?token=1`, referrer: "https://site.example/page" });
  await waitFor(manager, item => item.state === "completed");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(marked.at(-1), { path: join(dir, "setup.zip"), url: `${base}/setup.zip?token=1`, referrer: "https://site.example/page", isPrivate: false });
  // Files Squelch made itself from a web image.
  const saved = await manager.saveBytes({ url: "https://site.example/cat.webp", fileName: "cat.jpg", bytes: Buffer.from("jpg"), isPrivate: true });
  assert.deepEqual(marked.at(-1), { path: saved.savePath, url: "https://site.example/cat.webp", referrer: "", isPrivate: true });
  // A download yt-dlp made.
  const external = manager.startExternal({ url: "https://video.example/watch?v=1", fileName: "Video.mp4" });
  external.done(join(dir, "Video.mp4"));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(marked.at(-1), { path: join(dir, "Video.mp4"), url: "https://video.example/watch?v=1", referrer: "", isPrivate: false });
  assert.equal(marked.length, 3);
});

test("disk images, macro documents and other launchable files are flagged as risky", () => {
  for (const name of ["a.iso", "a.img", "a.vhd", "a.vhdx", "a.chm", "a.cpl", "a.msc", "a.docm", "a.xlsm", "a.pptm", "a.one", "a.sct", "a.wsh", "a.url", "a.ps1", "a.appref-ms", "a.settingcontent-ms", "a.pif", "a.scf", "a.xll", "a.dotm"]) {
    assert.equal(isRiskyFile(name), true, name);
  }
  // Opened in the default browser or a viewer, not run: no "can run programs" warning.
  for (const name of ["a.pdf", "a.zip", "a.mp4", "a.txt", "a.png", "a.html", "a.svg"]) assert.equal(isRiskyFile(name), false, name);
});
