import { open, rename, rm } from "node:fs/promises";

// IDM-style segmented downloading: one file fetched over several HTTP range requests at once,
// with dynamic splitting (a finished connection takes over half of the largest remaining
// piece), per-connection retries, a shared speed limit, and resumable state.

export const DEFAULT_CONNECTIONS = 8;
export const MIN_SPLIT = 1024 * 1024;
const MAX_RETRIES = 6;
const STALL_MS = 30_000;

export class RestartNeeded extends Error {}

// An error that remembers its HTTP status, so a dead link (403, 404, 410) is not retried and can be told apart.
export const httpError = status => Object.assign(new Error(`Server answered ${status}`), { status });
const DEAD_LINK = new Set([403, 404, 410]);

export function parseContentDisposition(header) {
  const value = String(header ?? "");
  const extended = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/iu.exec(value);
  if (extended) {
    try { return decodeURIComponent(extended[2].trim().replace(/^"|"$/gu, "")); } catch { /* fall through */ }
  }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/iu.exec(value);
  return plain ? (plain[2] ?? plain[1]).trim() : "";
}

export function totalFromContentRange(header) {
  const match = /bytes\s+\d+-\d+\/(\d+)/iu.exec(String(header ?? ""));
  return match ? Number(match[1]) : -1;
}

// Shared bytes-per-second budget across every connection; 0 means unlimited.
export function createRateLimiter({ now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  let rate = 0;
  let available = 0;
  let last = now();
  return {
    setRate(bytesPerSecond) {
      rate = Math.max(0, Number(bytesPerSecond) || 0);
      available = Math.min(available, rate);
    },
    getRate: () => rate,
    async take(bytes) {
      while (rate > 0) {
        const time = now();
        available = Math.min(rate, available + ((time - last) / 1000) * rate);
        last = time;
        if (available >= Math.min(bytes, rate)) {
          available -= bytes;
          return;
        }
        await sleep(Math.max(10, ((Math.min(bytes, rate) - available) / rate) * 1000));
      }
    }
  };
}

function planSegments(total, connections) {
  const count = Math.max(1, Math.min(connections, Math.floor(total / MIN_SPLIT) || 1));
  const size = Math.ceil(total / count);
  return Array.from({ length: count }, (_, index) => ({
    start: index * size, end: Math.min(total, (index + 1) * size) - 1, pos: index * size
  })).filter(segment => segment.start <= segment.end);
}

/**
 * One download. `state` (from a previous run) resumes it. Call prepare() to see what the
 * server offers (size, type, name, resumability) before committing, then run().
 */
export function createDownloadJob({
  url, partPath, headers = {}, fetchImpl, connections = DEFAULT_CONNECTIONS, limiter = createRateLimiter(),
  state = null, onProgress = () => {}, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), fs = { open, rename, rm },
  stallMs = STALL_MS
}) {
  const controller = new AbortController();
  let info = state ? { ...state } : null;
  let probe = null;
  let stopReason = null;
  let prepared = false;

  // Each request gets its own abort switch. Stopping only the reader would leave Chromium's
  // connection open, and it allows just 6 per server, so abandoned requests would block new ones.
  async function request(target, options = {}) {
    const own = new AbortController();
    const stop = () => own.abort();
    controller.signal.addEventListener("abort", stop, { once: true });
    try {
      const response = await fetchImpl(target, { ...options, signal: own.signal });
      response.foxAbort = () => {
        controller.signal.removeEventListener("abort", stop);
        own.abort();
      };
      return response;
    } catch (error) {
      controller.signal.removeEventListener("abort", stop);
      throw error;
    }
  }

  const received = () => info?.segments?.reduce((sum, segment) => sum + (segment.pos - segment.start), 0) ?? info?.received ?? 0;
  const snapshot = () => ({ ...info, segments: info.segments?.map(segment => ({ ...segment })), received: received() });

  async function prepare() {
    if (prepared || (info?.segments?.length && info.resumable)) {
      prepared = true;
      return snapshot();
    }
    prepared = true;
    const response = await request(url, { headers: { ...headers, Range: "bytes=0-" } });
    if (!response.ok) {
      response.foxAbort();
      throw httpError(response.status);
    }
    const ranged = response.status === 206;
    const total = ranged ? totalFromContentRange(response.headers.get("content-range")) : Number(response.headers.get("content-length") ?? -1);
    info = {
      url, finalUrl: response.url || url, total: Number.isFinite(total) ? total : -1,
      resumable: ranged && total > 0,
      etag: response.headers.get("etag") ?? "", lastModified: response.headers.get("last-modified") ?? "",
      mime: (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase(),
      suggestedName: parseContentDisposition(response.headers.get("content-disposition")),
      segments: ranged && total > 0 ? planSegments(total, connections) : null, received: 0
    };
    probe = response;
    return snapshot();
  }

  async function readInto(file, segment, response) {
    const reader = response.body.getReader();
    // A connection that goes silent is dropped and retried rather than waited on forever.
    let stalled = false;
    let watchdog = null;
    const arm = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => { stalled = true; response.foxAbort?.(); }, stallMs);
    };
    try {
      while (true) {
        arm();
        const { done, value } = await reader.read().catch(error => {
          throw stalled ? new Error("Connection stalled") : error;
        });
        if (done) break;
        const room = segment ? segment.end - segment.pos + 1 : value.length;
        const chunk = room < value.length ? value.subarray(0, Math.max(0, room)) : value;
        if (chunk.length) {
          await limiter.take(chunk.length);
          const position = segment ? segment.pos : info.received;
          await file.write(chunk, 0, chunk.length, position);
          if (segment) segment.pos += chunk.length;
          else info.received += chunk.length;
          onProgress(snapshot());
        }
        if (segment && segment.pos > segment.end) break;
      }
    } finally {
      clearTimeout(watchdog);
      await reader.cancel().catch(() => {});
      // Ends the request itself, freeing its connection (it may have more data we no longer need).
      response.foxAbort?.();
    }
  }

  async function fetchRange(segment) {
    const validator = info.etag && !info.etag.startsWith("W/") ? info.etag : info.lastModified;
    const response = await request(info.finalUrl ?? url, {
      headers: { ...headers, Range: `bytes=${segment.pos}-${segment.end}`, ...(validator ? { "If-Range": validator } : {}) }
    });
    if (response.status === 200) {
      response.foxAbort();
      throw new RestartNeeded("The file changed on the server");
    }
    if (response.status !== 206) {
      response.foxAbort();
      throw httpError(response.status);
    }
    return response;
  }

  async function runSegmented(file) {
    const segments = info.segments;
    const active = new Set();
    let failure = null;

    const nextSegment = () => {
      const waiting = segments.find(segment => segment.pos <= segment.end && !active.has(segment));
      if (waiting) return waiting;
      // Dynamic splitting: take over the back half of the largest piece still downloading.
      const largest = [...active].filter(segment => segment.end - segment.pos + 1 >= 2 * MIN_SPLIT)
        .sort((a, b) => (b.end - b.pos) - (a.end - a.pos))[0];
      if (!largest) return null;
      const middle = largest.pos + Math.floor((largest.end - largest.pos + 1) / 2);
      const piece = { start: middle, end: largest.end, pos: middle };
      largest.end = middle - 1;
      segments.push(piece);
      return piece;
    };

    const worker = async (first, firstResponse) => {
      let segment = first;
      let response = firstResponse;
      while (segment && !controller.signal.aborted && !failure) {
        active.add(segment);
        let attempt = 0;
        while (segment.pos <= segment.end && !controller.signal.aborted) {
          try {
            await readInto(file, segment, response ?? await fetchRange(segment));
            response = null;
            if (segment.pos <= segment.end) throw new Error("Connection closed early");
          } catch (error) {
            response = null;
            if (controller.signal.aborted) break;
            if (error instanceof RestartNeeded || DEAD_LINK.has(error.status)) { failure = error; break; }
            if (++attempt > MAX_RETRIES) { failure = error; break; }
            await sleep(Math.min(30_000, 1000 * 2 ** (attempt - 1)));
          }
        }
        active.delete(segment);
        segment = failure || controller.signal.aborted ? null : nextSegment();
      }
    };

    const starters = [];
    const firstOpen = segments.find(segment => segment.pos <= segment.end);
    if (probe && firstOpen?.pos === 0) starters.push(worker(firstOpen, probe));
    else probe?.foxAbort?.();
    probe = null;
    while (starters.length < connections) {
      const segment = segments.find(item => item.pos <= item.end && !active.has(item));
      if (!segment) break;
      active.add(segment);
      starters.push(worker(segment, null).finally(() => active.delete(segment)));
    }
    await Promise.all(starters);
    if (failure) throw failure;
  }

  async function runSingle(file) {
    // No range support: one connection from the start; a retry must start over.
    let attempt = 0;
    while (!controller.signal.aborted) {
      try {
        const response = probe ?? await request(url, { headers });
        probe = null;
        if (!response.ok) {
          response.foxAbort?.();
          throw httpError(response.status);
        }
        info.received = 0;
        await file.truncate(0);
        await readInto(file, null, response);
        return;
      } catch (error) {
        probe = null;
        if (controller.signal.aborted || DEAD_LINK.has(error.status) || ++attempt > MAX_RETRIES) throw error;
        await sleep(Math.min(30_000, 1000 * 2 ** (attempt - 1)));
      }
    }
  }

  async function run(finalPath) {
    if (!info) await prepare();
    const resuming = Boolean(state?.segments?.length && info.resumable);
    const file = await fs.open(partPath, resuming ? "r+" : "w").catch(error => {
      if (resuming) return fs.open(partPath, "w");
      throw error;
    });
    try {
      if (!resuming && info.total > 0 && info.resumable) await file.truncate(info.total);
      if (info.resumable) await runSegmented(file);
      else await runSingle(file);
    } catch (error) {
      await file.close();
      if (controller.signal.aborted) return { status: stopReason ?? "paused", state: snapshot() };
      if (error instanceof RestartNeeded) return { status: "restart", state: snapshot() };
      return { status: "failed", error: error.message, httpStatus: error.status ?? null, state: snapshot() };
    }
    await file.close();
    if (controller.signal.aborted) {
      if (stopReason === "cancelled") await fs.rm(partPath, { force: true });
      return { status: stopReason ?? "paused", state: snapshot() };
    }
    await fs.rename(partPath, finalPath);
    return { status: "completed", state: snapshot() };
  }

  return {
    prepare,
    run,
    pause() { stopReason = "paused"; controller.abort(); },
    async cancel() {
      stopReason = "cancelled";
      controller.abort();
      probe?.foxAbort?.();
    },
    discardProbe: () => probe?.foxAbort?.(),
    state: () => (info ? snapshot() : null)
  };
}
