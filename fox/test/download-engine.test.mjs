import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

import { createDownloadJob, createRateLimiter, MIN_SPLIT, parseContentDisposition, totalFromContentRange } from "../download-engine.mjs";
import { listenLocal } from "./listen-helper.mjs";

const FILE = randomBytes(5 * MIN_SPLIT + 12345);

// A file server that supports (or refuses) ranges and counts requests.
async function server(t, { ranges = true, etag = '"v1"', dropAfter = 0 } = {}) {
  const stats = { requests: 0, rangeRequests: 0 };
  const httpServer = createServer((request, response) => {
    stats.requests++;
    const match = /bytes=(\d+)-(\d*)/u.exec(request.headers.range ?? "");
    const ifRange = request.headers["if-range"];
    const headers = { "Content-Type": "application/octet-stream", "Content-Disposition": 'attachment; filename="data.bin"', ETag: etag };
    if (ranges && match && (!ifRange || ifRange === etag)) {
      stats.rangeRequests++;
      const start = Number(match[1]);
      const end = match[2] ? Number(match[2]) : FILE.length - 1;
      response.writeHead(206, { ...headers, "Accept-Ranges": "bytes", "Content-Range": `bytes ${start}-${end}/${FILE.length}`, "Content-Length": end - start + 1 });
      const body = FILE.subarray(start, end + 1);
      if (dropAfter && stats.rangeRequests === 2) {
        response.write(body.subarray(0, dropAfter));
        response.destroy();
        return;
      }
      response.end(body);
      return;
    }
    response.writeHead(200, { ...headers, "Content-Length": FILE.length });
    response.end(FILE);
  });
  await listenLocal(httpServer);
  t.after(() => new Promise(resolve => httpServer.close(resolve)));
  return { url: `http://127.0.0.1:${httpServer.address().port}/file`, stats };
}

async function workdir(t) {
  const dir = await mkdtemp(join(tmpdir(), "fox-engine-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("parses download names and range totals", () => {
  assert.equal(parseContentDisposition('attachment; filename="report 2026.pdf"'), "report 2026.pdf");
  assert.equal(parseContentDisposition("attachment; filename*=UTF-8''%E2%82%AC%20rates.pdf"), "€ rates.pdf");
  assert.equal(parseContentDisposition("inline"), "");
  assert.equal(totalFromContentRange("bytes 0-99/12345"), 12345);
  assert.equal(totalFromContentRange("bytes */0"), -1);
});

test("downloads a file over several connections and it matches byte for byte", async t => {
  const { url, stats } = await server(t);
  const dir = await workdir(t);
  const job = createDownloadJob({ url, partPath: join(dir, "data.part"), fetchImpl: fetch, connections: 4, sleep: async () => {} });
  const info = await job.prepare();
  assert.equal(info.total, FILE.length);
  assert.equal(info.resumable, true);
  assert.equal(info.suggestedName, "data.bin");
  assert.equal(info.segments.length, 4);
  const result = await job.run(join(dir, "data.bin"));
  assert.equal(result.status, "completed");
  assert.ok((await readFile(join(dir, "data.bin"))).equals(FILE));
  assert.ok(stats.rangeRequests >= 4, `used ${stats.rangeRequests} range requests`);
});

test("retries a dropped connection and still produces the exact file", async t => {
  const { url } = await server(t, { dropAfter: 1000 });
  const dir = await workdir(t);
  const job = createDownloadJob({ url, partPath: join(dir, "d.part"), fetchImpl: fetch, connections: 3, sleep: async () => {} });
  const result = await job.run(join(dir, "d.bin"));
  assert.equal(result.status, "completed");
  assert.ok((await readFile(join(dir, "d.bin"))).equals(FILE));
});

test("pauses, then resumes from saved state without re-downloading finished bytes", async t => {
  const { url, stats } = await server(t);
  const dir = await workdir(t);
  const limiter = createRateLimiter();
  limiter.setRate(2 * MIN_SPLIT);
  let paused = false;
  const first = createDownloadJob({
    url, partPath: join(dir, "r.part"), fetchImpl: fetch, connections: 2, limiter,
    onProgress: state => { if (!paused && state.received > MIN_SPLIT) { paused = true; first.pause(); } }
  });
  const pausedResult = await first.run(join(dir, "r.bin"));
  assert.equal(pausedResult.status, "paused");
  const savedReceived = pausedResult.state.received;
  assert.ok(savedReceived > 0 && savedReceived < FILE.length);
  await assert.rejects(stat(join(dir, "r.bin")), "not renamed while unfinished");

  const requestsBefore = stats.rangeRequests;
  let firstProgress = null;
  const second = createDownloadJob({
    url, partPath: join(dir, "r.part"), fetchImpl: fetch, connections: 2, state: pausedResult.state, sleep: async () => {},
    onProgress: state => { firstProgress ??= state.received; }
  });
  const done = await second.run(join(dir, "r.bin"));
  assert.equal(done.status, "completed");
  assert.ok(firstProgress > savedReceived, "resumed where it stopped");
  assert.ok(stats.rangeRequests > requestsBefore);
  assert.ok((await readFile(join(dir, "r.bin"))).equals(FILE));
});

test("restarts instead of mixing versions when the file changed on the server", async t => {
  const { url } = await server(t, { etag: '"v2"' });
  const dir = await workdir(t);
  const stale = { url, finalUrl: url, total: FILE.length, resumable: true, etag: '"v1"', lastModified: "", segments: [{ start: 0, end: FILE.length - 1, pos: 1000 }] };
  const job = createDownloadJob({ url, partPath: join(dir, "c.part"), fetchImpl: fetch, state: stale, sleep: async () => {} });
  const result = await job.run(join(dir, "c.bin"));
  assert.equal(result.status, "restart");
});

test("falls back to one connection when the server has no range support", async t => {
  const { url, stats } = await server(t, { ranges: false });
  const dir = await workdir(t);
  const job = createDownloadJob({ url, partPath: join(dir, "s.part"), fetchImpl: fetch, sleep: async () => {} });
  const info = await job.prepare();
  assert.equal(info.resumable, false);
  assert.equal((await job.run(join(dir, "s.bin"))).status, "completed");
  assert.ok((await readFile(join(dir, "s.bin"))).equals(FILE));
  assert.equal(stats.requests, 1, "the probe response is reused");
});

test("cancelling deletes the partial file", async t => {
  const { url } = await server(t);
  const dir = await workdir(t);
  const limiter = createRateLimiter();
  limiter.setRate(MIN_SPLIT);
  const job = createDownloadJob({ url, partPath: join(dir, "x.part"), fetchImpl: fetch, limiter, onProgress: () => { void job.cancel(); } });
  const result = await job.run(join(dir, "x.bin"));
  assert.equal(result.status, "cancelled");
  await assert.rejects(stat(join(dir, "x.part")));
});

test("the speed limit holds throughput near the chosen rate", async () => {
  let clock = 0;
  const limiter = createRateLimiter({ now: () => clock, sleep: async ms => { clock += ms; } });
  limiter.setRate(1000);
  for (let index = 0; index < 10; index++) await limiter.take(500);
  assert.ok(clock >= 4000 && clock <= 5200, `took ${clock} ms of simulated time for 5000 bytes at 1000 B/s`);
});

test("ends every request it stops reading, so browser connection slots are freed", async t => {
  const { url } = await server(t);
  const dir = await workdir(t);
  const signals = [];
  const fetchImpl = (target, options) => {
    signals.push(options.signal);
    return fetch(target, options);
  };
  const job = createDownloadJob({ url, partPath: join(dir, "data.part"), fetchImpl, connections: 4, sleep: async () => {} });
  const result = await job.run(join(dir, "data.bin"));
  assert.equal(result.status, "completed");
  assert.ok((await readFile(join(dir, "data.bin"))).equals(FILE));
  assert.ok(signals.length >= 4);
  assert.ok(signals.every(signal => signal.aborted), "no request is left open");
});

test("drops a connection that goes silent and retries it", async t => {
  let stalls = 0;
  const httpServer = createServer((request, response) => {
    const match = /bytes=(\d+)-(\d*)/u.exec(request.headers.range ?? "");
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : FILE.length - 1;
    response.writeHead(206, { "Content-Range": `bytes ${start}-${end}/${FILE.length}`, "Content-Length": end - start + 1, ETag: '"s"' });
    if (start > 0 && stalls++ === 0) return response.write(FILE.subarray(start, start + 1000));
    response.end(FILE.subarray(start, end + 1));
  });
  await listenLocal(httpServer);
  t.after(() => { httpServer.closeAllConnections(); return new Promise(resolve => httpServer.close(resolve)); });
  const dir = await workdir(t);
  const job = createDownloadJob({
    url: `http://127.0.0.1:${httpServer.address().port}/file`, partPath: join(dir, "data.part"),
    fetchImpl: fetch, connections: 2, sleep: async () => {}, stallMs: 300
  });
  const result = await job.run(join(dir, "data.bin"));
  assert.equal(result.status, "completed");
  assert.equal(stalls >= 1, true);
  assert.ok((await readFile(join(dir, "data.bin"))).equals(FILE));
});
