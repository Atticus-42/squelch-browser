import { createDecipheriv } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";

// Downloads unencrypted HLS (m3u8) streams: picks the best quality, fetches the segments a
// few at a time, and writes them in order into one .ts file (or .mp4 for fMP4 streams).
// Plain AES-128 streams (key served at a URL) are decrypted segment by segment. Real DRM
// (SAMPLE-AES, Widevine/FairPlay key formats) and live streams are refused.

export class UnsupportedStream extends Error {}

function attributes(line) {
  const result = {};
  for (const match of line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/gu)) result[match[1]] = match[2].replace(/^"|"$/gu, "");
  return result;
}

// True when a key tag is off (NONE) or plain AES-128 with the standard "identity" key format.
// Anything else (SAMPLE-AES, Widevine, FairPlay...) needs a DRM licence we cannot get.
function isPlainKey(info) {
  if (info.METHOD === "NONE") return true;
  return info.METHOD === "AES-128" && (info.KEYFORMAT ?? "identity") === "identity";
}

// The IV from a key tag is a hex number (0x prefix); short values are zero-padded on the left.
function parseIv(text) {
  if (!/^0[xX][0-9a-fA-F]{1,32}$/u.test(text)) throw new UnsupportedStream("The stream has an invalid encryption IV");
  return Buffer.from(text.slice(2).padStart(32, "0"), "hex");
}

// When the playlist gives no IV, the segment number stands in for it, as a 16-byte big-endian value.
function sequenceIv(sequence) {
  const iv = Buffer.alloc(16);
  iv.writeBigUInt64BE(BigInt(sequence), 8);
  return iv;
}

export function parsePlaylist(text, baseUrl) {
  const lines = String(text).split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  if (lines[0] !== "#EXTM3U") throw new UnsupportedStream("Not an HLS playlist");
  const resolve = uri => new URL(uri, baseUrl).href;
  if (lines.some(line => line.startsWith("#EXT-X-STREAM-INF"))) {
    const variants = [];
    lines.forEach((line, index) => {
      if (!line.startsWith("#EXT-X-STREAM-INF")) return;
      const next = lines.slice(index + 1).find(item => !item.startsWith("#"));
      const info = attributes(line.slice(line.indexOf(":") + 1));
      if (next) variants.push({ uri: resolve(next), bandwidth: Number(info.BANDWIDTH) || 0, resolution: info.RESOLUTION ?? "" });
    });
    // A session key is only a hint to preload keys, so plain AES-128 is fine; anything else is DRM.
    const protectedSession = lines.some(line => line.startsWith("#EXT-X-SESSION-KEY") && !isPlainKey(attributes(line.slice(line.indexOf(":") + 1))));
    return { type: "master", variants: variants.sort((a, b) => b.bandwidth - a.bandwidth), encrypted: protectedSession };
  }
  const segments = [];
  let map = null;
  let encrypted = false; // true means unsupported protection (DRM), not plain AES-128
  let key = null; // the AES-128 key in force for the segments that follow, if any
  let mapKey = null;
  const mediaSequence = Number(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/mu.exec(lines.join("\n"))?.[1]) || 0;
  let byterange = null;
  let nextOffset = 0;
  for (const line of lines) {
    if (line.startsWith("#EXT-X-KEY")) {
      const info = attributes(line.slice(line.indexOf(":") + 1));
      if (!isPlainKey(info)) encrypted = true;
      else if (info.METHOD === "NONE") key = null;
      else if (!info.URI) throw new UnsupportedStream("The stream's encryption key has no address");
      else key = { uri: resolve(info.URI), iv: info.IV ? parseIv(info.IV) : null };
    } else if (line.startsWith("#EXT-X-MAP")) {
      map = resolve(attributes(line.slice(line.indexOf(":") + 1)).URI);
      mapKey = key;
    } else if (line.startsWith("#EXT-X-BYTERANGE")) {
      const [length, offset] = line.slice(line.indexOf(":") + 1).split("@").map(Number);
      byterange = { offset: Number.isFinite(offset) ? offset : nextOffset, length };
      nextOffset = byterange.offset + length;
    } else if (!line.startsWith("#")) {
      segments.push({ uri: resolve(line), byterange, key, sequence: mediaSequence + segments.length });
      byterange = null;
    }
  }
  return { type: "media", segments, map, mapKey, encrypted, live: !lines.includes("#EXT-X-ENDLIST") };
}

/**
 * A download job for an HLS stream with the same shape as the segmented file downloader:
 * prepare() → run(finalPath) with pause()/cancel(). Resuming starts the stream over.
 */
export function createHlsJob({ url, partPath, fetchImpl, concurrency = 4, onProgress = () => {}, fs = { open, rename, rm } }) {
  const controller = new AbortController();
  let plan = null;
  let stopReason = null;
  let received = 0;
  let done = 0;

  const fetchText = async target => {
    const response = await fetchImpl(target, { signal: controller.signal });
    if (!response.ok) throw new Error(`Server answered ${response.status}`);
    return response.text();
  };
  const fetchBytes = async (target, byterange) => {
    const headers = byterange ? { Range: `bytes=${byterange.offset}-${byterange.offset + byterange.length - 1}` } : {};
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetchImpl(target, { headers, signal: controller.signal });
        if (!response.ok) throw new Error(`Server answered ${response.status}`);
        return new Uint8Array(await response.arrayBuffer());
      } catch (error) {
        if (controller.signal.aborted || attempt >= 4) throw error;
        await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
      }
    }
  };
  // Each key is fetched once (with the same cookies/referrer as segments) and shared by every segment.
  const keys = new Map();
  const fetchKey = uri => {
    if (!keys.has(uri)) {
      keys.set(uri, fetchBytes(uri, null).then(bytes => {
        if (bytes.length !== 16) throw new Error(`The stream's encryption key is ${bytes.length} bytes instead of 16, so it can't be decrypted`);
        return bytes;
      }).catch(error => { keys.delete(uri); throw error; }));
    }
    return keys.get(uri);
  };
  const fetchSegment = async segment => {
    const bytes = await fetchBytes(segment.uri, segment.byterange);
    if (!segment.key) return bytes;
    const key = await fetchKey(segment.key.uri);
    try {
      const decipher = createDecipheriv("aes-128-cbc", key, segment.key.iv ?? sequenceIv(segment.sequence));
      return new Uint8Array(Buffer.concat([decipher.update(bytes), decipher.final()]));
    } catch {
      throw new Error("A segment could not be decrypted (wrong key or damaged data)");
    }
  };
  const state = () => ({ url, total: -1, resumable: false, received, segmentsDone: done, segmentCount: plan?.segments.length ?? 0 });

  async function prepare() {
    if (plan) return { ...state(), extension: plan.map ? ".mp4" : ".ts", mime: "application/vnd.apple.mpegurl" };
    let playlist = parsePlaylist(await fetchText(url), url);
    if (playlist.type === "master") {
      if (playlist.encrypted) throw new UnsupportedStream("This stream is protected (DRM) and can't be downloaded");
      const best = playlist.variants[0];
      if (!best) throw new UnsupportedStream("No playable stream found");
      playlist = parsePlaylist(await fetchText(best.uri), best.uri);
    }
    if (playlist.encrypted) throw new UnsupportedStream("This stream is protected by DRM and can't be downloaded");
    // The init section of an fMP4 stream has its own IV rules; refuse rather than write a broken file.
    if (playlist.map && (playlist.mapKey || playlist.segments.some(item => item.key))) throw new UnsupportedStream("Encrypted fMP4 streams aren't supported yet");
    if (playlist.live) throw new UnsupportedStream("Live streams can't be downloaded");
    if (!playlist.segments.length) throw new UnsupportedStream("The stream has no segments");
    plan = playlist;
    return { ...state(), extension: plan.map ? ".mp4" : ".ts", mime: "application/vnd.apple.mpegurl" };
  }

  async function run(finalPath) {
    if (!plan) await prepare();
    const file = await fs.open(partPath, "w");
    received = 0;
    done = 0;
    try {
      let position = 0;
      const write = async bytes => {
        await file.write(bytes, 0, bytes.length, position);
        position += bytes.length;
        received += bytes.length;
      };
      if (plan.map) await write(await fetchBytes(plan.map, null));
      // Fetch several segments ahead, but write them strictly in order.
      const pending = new Map();
      let next = 0;
      let writeIndex = 0;
      const launch = () => {
        while (next < plan.segments.length && pending.size < concurrency) {
          const index = next++;
          pending.set(index, fetchSegment(plan.segments[index]));
        }
      };
      launch();
      while (writeIndex < plan.segments.length) {
        const bytes = await pending.get(writeIndex);
        pending.delete(writeIndex);
        await write(bytes);
        writeIndex++;
        done = writeIndex;
        onProgress(state());
        launch();
      }
    } catch (error) {
      await file.close();
      if (controller.signal.aborted) {
        if (stopReason === "cancelled") await fs.rm(partPath, { force: true });
        return { status: stopReason ?? "paused", state: state() };
      }
      return { status: "failed", error: error.message, state: state() };
    }
    await file.close();
    await fs.rename(partPath, finalPath);
    return { status: "completed", state: { ...state(), total: received } };
  }

  return {
    prepare,
    run,
    pause() { stopReason = "paused"; controller.abort(); },
    async cancel() { stopReason = "cancelled"; controller.abort(); },
    discardProbe: async () => {},
    state
  };
}
