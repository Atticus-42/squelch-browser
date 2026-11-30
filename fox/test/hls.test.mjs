import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHlsJob, parsePlaylist } from "../hls.mjs";
import { listenLocal } from "./listen-helper.mjs";

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080
hd/index.m3u8`;
const media = count => `#EXTM3U
#EXT-X-TARGETDURATION:4
${Array.from({ length: count }, (_, index) => `#EXTINF:4.0,\nseg${index}.ts`).join("\n")}
#EXT-X-ENDLIST`;

test("parses master and media playlists, flagging encryption and live streams", () => {
  const master = parsePlaylist(MASTER, "https://cdn.example/v/master.m3u8");
  assert.equal(master.type, "master");
  assert.equal(master.variants[0].uri, "https://cdn.example/v/hd/index.m3u8", "best quality first");
  const vod = parsePlaylist(media(3), "https://cdn.example/v/hd/index.m3u8");
  assert.deepEqual(vod.segments.map(item => item.uri.split("/").pop()), ["seg0.ts", "seg1.ts", "seg2.ts"]);
  assert.equal(vod.live, false);
  assert.equal(parsePlaylist("#EXTM3U\n#EXTINF:4,\na.ts", "https://x.example/").live, true);
  const aes = parsePlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST', "https://x.example/");
  assert.equal(aes.encrypted, false, "plain AES-128 is downloadable");
  assert.equal(aes.segments[0].key.uri, "https://x.example/k");
  assert.equal(parsePlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="k"\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST', "https://x.example/").encrypted, true);
  assert.equal(parsePlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST', "https://x.example/").encrypted, false);
  const fmp4 = parsePlaylist('#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\n1.m4s\n#EXT-X-ENDLIST', "https://x.example/v/");
  assert.equal(fmp4.map, "https://x.example/v/init.mp4");
});

test("downloads the best variant's segments in order into one file", async t => {
  const segment = index => Buffer.from(`[segment ${index}]`.padEnd(2000, String(index % 10)));
  const server = createServer((request, response) => {
    const path = request.url;
    if (path === "/master.m3u8") return response.end(MASTER);
    if (path === "/hd/index.m3u8") return response.end(media(12));
    const match = /^\/hd\/seg(\d+)\.ts$/u.exec(path);
    // Deliver later segments sooner to prove ordering doesn't depend on arrival.
    if (match) return setTimeout(() => response.end(segment(Number(match[1]))), (12 - Number(match[1])) * 5);
    response.statusCode = 404;
    response.end();
  });
  await listenLocal(server);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const dir = await mkdtemp(join(tmpdir(), "fox-hls-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const job = createHlsJob({ url: `http://127.0.0.1:${server.address().port}/master.m3u8`, partPath: join(dir, "v.part"), fetchImpl: fetch });
  const info = await job.prepare();
  assert.equal(info.extension, ".ts");
  assert.equal(info.segmentCount, 12);
  const result = await job.run(join(dir, "video.ts"));
  assert.equal(result.status, "completed");
  const expected = Buffer.concat(Array.from({ length: 12 }, (_, index) => segment(index)));
  assert.ok((await readFile(join(dir, "video.ts"))).equals(expected));
});

test("refuses encrypted streams", async t => {
  const server = createServer((_request, response) => response.end('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://drm",KEYFORMAT="com.apple.streamingkeydelivery"\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST'));
  await listenLocal(server);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const job = createHlsJob({ url: `http://127.0.0.1:${server.address().port}/x.m3u8`, partPath: "unused", fetchImpl: fetch });
  await assert.rejects(job.prepare(), /DRM/u);
});

// Builds a tiny fake AES-128 stream: encrypts known bytes and serves playlist, keys and segments
// through a fake fetch, so no network is needed. Returns what the job should end up writing.
function fakeStream({ playlist, keys, segments }) {
  const requested = [];
  const files = { "https://s.example/v/index.m3u8": Buffer.from(playlist), ...keys, ...segments };
  const fetchImpl = async target => {
    requested.push(target);
    const body = files[target];
    if (!body) return { ok: false, status: 404 };
    return { ok: true, status: 200, text: async () => body.toString(), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) };
  };
  return { fetchImpl, requested };
}
const encrypt = (plain, key, iv) => {
  const cipher = createCipheriv("aes-128-cbc", key, iv);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
};
const sequenceIv = number => { const iv = Buffer.alloc(16); iv.writeUInt32BE(number, 12); return iv; };
const KEY_A = Buffer.from("0123456789abcdef");
const KEY_B = Buffer.from("fedcba9876543210");
const plainOf = index => Buffer.from(`[plain segment ${index}]`.padEnd(100 + index, "x"));

async function downloadFake(t, stream) {
  const dir = await mkdtemp(join(tmpdir(), "fox-hls-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const job = createHlsJob({ url: "https://s.example/v/index.m3u8", partPath: join(dir, "v.part"), fetchImpl: stream.fetchImpl });
  const result = await job.run(join(dir, "video.ts"));
  return { result, output: result.status === "completed" ? await readFile(join(dir, "video.ts")) : null };
}

test("decrypts AES-128 segments with an explicit IV", async t => {
  const iv = Buffer.from("00112233445566778899aabbccddeeff", "hex");
  const stream = fakeStream({
    playlist: `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x${iv.toString("hex")}\n#EXTINF:4,\ns0.ts\n#EXTINF:4,\ns1.ts\n#EXT-X-ENDLIST`,
    keys: { "https://s.example/v/key.bin": KEY_A },
    segments: { "https://s.example/v/s0.ts": encrypt(plainOf(0), KEY_A, iv), "https://s.example/v/s1.ts": encrypt(plainOf(1), KEY_A, iv) }
  });
  const { result, output } = await downloadFake(t, stream);
  assert.equal(result.status, "completed");
  assert.ok(output.equals(Buffer.concat([plainOf(0), plainOf(1)])));
  assert.equal(stream.requested.filter(item => item.endsWith("key.bin")).length, 1, "key is fetched once and cached");
});

test("uses the media sequence number as the IV when none is given", async t => {
  const stream = fakeStream({
    playlist: `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:4,\ns0.ts\n#EXTINF:4,\ns1.ts\n#EXT-X-ENDLIST`,
    keys: { "https://s.example/v/key.bin": KEY_A },
    segments: { "https://s.example/v/s0.ts": encrypt(plainOf(0), KEY_A, sequenceIv(7)), "https://s.example/v/s1.ts": encrypt(plainOf(1), KEY_A, sequenceIv(8)) }
  });
  const { result, output } = await downloadFake(t, stream);
  assert.equal(result.status, "completed");
  assert.ok(output.equals(Buffer.concat([plainOf(0), plainOf(1)])));
});

test("follows a key change in the middle of the playlist", async t => {
  const stream = fakeStream({
    playlist: `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="a.key"\n#EXTINF:4,\ns0.ts\n#EXT-X-KEY:METHOD=AES-128,URI="b.key"\n#EXTINF:4,\ns1.ts\n#EXT-X-ENDLIST`,
    keys: { "https://s.example/v/a.key": KEY_A, "https://s.example/v/b.key": KEY_B },
    segments: { "https://s.example/v/s0.ts": encrypt(plainOf(0), KEY_A, sequenceIv(0)), "https://s.example/v/s1.ts": encrypt(plainOf(1), KEY_B, sequenceIv(1)) }
  });
  const { result, output } = await downloadFake(t, stream);
  assert.equal(result.status, "completed");
  assert.ok(output.equals(Buffer.concat([plainOf(0), plainOf(1)])));
});

test("METHOD=NONE after a key leaves later segments untouched", async t => {
  const stream = fakeStream({
    playlist: `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="a.key"\n#EXTINF:4,\ns0.ts\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:4,\ns1.ts\n#EXT-X-ENDLIST`,
    keys: { "https://s.example/v/a.key": KEY_A },
    segments: { "https://s.example/v/s0.ts": encrypt(plainOf(0), KEY_A, sequenceIv(0)), "https://s.example/v/s1.ts": plainOf(1) }
  });
  const { result, output } = await downloadFake(t, stream);
  assert.equal(result.status, "completed");
  assert.ok(output.equals(Buffer.concat([plainOf(0), plainOf(1)])));
});

test("refuses SAMPLE-AES and Widevine key formats as DRM", async () => {
  for (const tag of ['METHOD=SAMPLE-AES,URI="k"', 'METHOD=SAMPLE-AES-CTR,URI="k"', 'METHOD=AES-128,URI="data:text/plain;base64,AA==",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"']) {
    const stream = fakeStream({ playlist: `#EXTM3U\n#EXT-X-KEY:${tag}\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST`, keys: {}, segments: {} });
    const job = createHlsJob({ url: "https://s.example/v/index.m3u8", partPath: "unused", fetchImpl: stream.fetchImpl });
    await assert.rejects(job.prepare(), /DRM/u, tag);
  }
});

test("fails with a plain message when the key is not 16 bytes", async t => {
  const stream = fakeStream({
    playlist: `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:4,\ns0.ts\n#EXT-X-ENDLIST`,
    keys: { "https://s.example/v/key.bin": Buffer.from("too short") },
    segments: { "https://s.example/v/s0.ts": encrypt(plainOf(0), KEY_A, sequenceIv(0)) }
  });
  const { result } = await downloadFake(t, stream);
  assert.equal(result.status, "failed");
  assert.match(result.error, /9 bytes instead of 16/u);
});

test("refuses encrypted fMP4 streams rather than writing a broken file", async () => {
  const stream = fakeStream({ playlist: `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\na.m4s\n#EXT-X-ENDLIST`, keys: {}, segments: {} });
  const job = createHlsJob({ url: "https://s.example/v/index.m3u8", partPath: "unused", fetchImpl: stream.fetchImpl });
  await assert.rejects(job.prepare(), /fMP4/u);
});