import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";

import { createDownloadJob, createRateLimiter, DEFAULT_CONNECTIONS } from "./download-engine.mjs";
import { isExpiredLink, matchesRefresh, REFRESH_WINDOW_MS, statusFromMessage } from "./download-refresh.mjs";
import { createHlsJob } from "./hls.mjs";
import { markFromWeb } from "./mark-of-the-web.mjs";

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu;
// Files that run code when opened: programs and scripts, shortcuts, disk images (they mount and hide
// what is inside from Mark of the Web), Office files with macros, help and control-panel files.
const RISKY = new Set([
  ".exe", ".msi", ".msix", ".msp", ".bat", ".cmd", ".com", ".scr", ".pif", ".ps1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".sct", ".hta",
  ".lnk", ".url", ".scf", ".appref-ms", ".application", ".settingcontent-ms", ".reg", ".jar", ".appx", ".appxbundle", ".msixbundle",
  ".iso", ".img", ".vhd", ".vhdx", ".chm", ".cpl", ".msc", ".one", ".docm", ".dotm", ".xlsm", ".xltm", ".xlam", ".xll", ".pptm", ".potm", ".ppam"
]);
const MAX_HISTORY = 500;

// IDM-style categories, used for filtering and (optionally) sorting into folders.
export const CATEGORIES = Object.freeze({
  Videos: [".mp4", ".mkv", ".webm", ".avi", ".mov", ".wmv", ".flv", ".m4v", ".ts", ".3gp", ".mpg", ".mpeg"],
  Music: [".mp3", ".m4a", ".flac", ".wav", ".ogg", ".opus", ".aac", ".wma"],
  Documents: [".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".rtf", ".odt", ".ods", ".odp", ".csv", ".epub", ".md"],
  Compressed: [".zip", ".rar", ".7z", ".tar", ".gz", ".bz2", ".xz", ".tgz", ".iso", ".img"],
  Programs: [".exe", ".msi", ".msix", ".appx", ".dmg", ".pkg", ".deb", ".rpm", ".apk", ".jar"],
  Images: [".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".bmp", ".svg", ".heic", ".tif", ".tiff"]
});

// A Windows-safe file name: no path parts, reserved characters, or device names.
export function safeFileName(value) {
  let name = basename(String(value ?? "").replace(/\\/gu, "/"))
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "_")
    .replace(/[. ]+$/u, "")
    .trim();
  if (!name || name === "." || name === "..") name = "download";
  const extension = extname(name);
  if (RESERVED.test(name.slice(0, name.length - extension.length))) name = `_${name}`;
  if (name.length > 180) name = name.slice(0, 180 - extension.length) + extension;
  return name;
}

export function uniqueSavePath(directory, fileName, exists) {
  const extension = extname(fileName);
  const stem = fileName.slice(0, fileName.length - extension.length);
  for (let copy = 0; copy < 1000; copy++) {
    const candidate = join(directory, copy ? `${stem} (${copy})${extension}` : fileName);
    if (!exists(candidate)) return candidate;
  }
  return join(directory, `${stem} (${Date.now()})${extension}`);
}

export function isRiskyFile(fileName) {
  return RISKY.has(extname(String(fileName)).toLowerCase());
}

export function categoryOf(fileName) {
  const extension = extname(String(fileName)).toLowerCase();
  return Object.entries(CATEGORIES).find(([, extensions]) => extensions.includes(extension))?.[0] ?? "Other";
}

const MIME_EXTENSIONS = { "application/pdf": ".pdf", "application/zip": ".zip", "video/mp4": ".mp4", "audio/mpeg": ".mp3", "image/png": ".png", "image/jpeg": ".jpg", "video/webm": ".webm", "audio/mp4": ".m4a", "video/mp2t": ".ts" };

export function nameFromUrl(url, suggested = "", mime = "") {
  let name = suggested;
  if (!name) {
    try { name = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? ""); } catch { name = ""; }
  }
  name = safeFileName(name || "download");
  if (!extname(name) && MIME_EXTENSIONS[mime]) name += MIME_EXTENSIONS[mime];
  return name;
}

function siteOfUrl(url) {
  try {
    const host = new URL(url).hostname.replace(/^www\./u, "");
    return host;
  } catch {
    return "";
  }
}

/**
 * Keeps every download: Squelch's own segmented downloads (queue, pause/resume across restarts,
 * speed limit) and, as a fallback, downloads left to Chromium. `fetchFor(partition, referrer)`
 * returns a fetch that uses the right browsing session (cookies/logins).
 */
export const PRIVATE_PARTITION = "fox-private";

export function createDownloadManager({
  downloadsDir, exists, stateFile = null, fetchFor = () => fetch, onChange = () => {}, onDone = () => {},
  onQueueFinished = () => {}, onNotice = () => {}, now = Date.now, options = {}, markFile = markFromWeb
}) {
  // Every finished file from the web gets Windows' Mark of the Web (see mark-of-the-web.mjs); it never fails.
  const mark = (path, { url = "", referrer = "", private: isPrivate = false }) =>
    Promise.resolve(markFile(path, { url, referrer, isPrivate: Boolean(isPrivate) })).catch(() => false);
  const records = new Map();
  const jobs = new Map();
  const reserved = new Set();
  const limiter = createRateLimiter();
  let settings = { connections: DEFAULT_CONNECTIONS, maxConcurrent: 3, speedLimit: 0, sortByType: false, siteFolders: [], ...options };
  limiter.setRate(settings.speedLimit);
  let saveTimer = null;
  let wasBusy = false;

  const isActive = record => record.state === "downloading" || record.state === "starting";

  function snapshot(record) {
    const { job, item, jobState, lastSample, cancel, ...visible } = record;
    return {
      ...visible, risky: isRiskyFile(record.fileName), category: categoryOf(record.fileName),
      // Waiting for the person to start the download again from the page that has the new link.
      waitingForAddress: record.expired === true && record.refreshUntil > now()
    };
  }

  function list() {
    return [...records.values()].sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq).map(snapshot);
  }

  function persist({ now: immediate = false } = {}) {
    if (!stateFile) return;
    clearTimeout(saveTimer);
    const write = () => {
      // Private browsing downloads stay in the list only until Squelch closes.
      const saved = [...records.values()].filter(record => !record.private && (!["browser", "tool"].includes(record.kind) || record.state === "completed"))
        .slice(-MAX_HISTORY)
        .map(({ job, item, lastSample, ...record }) => record);
      try {
        mkdirSync(dirname(stateFile), { recursive: true });
        const temporary = `${stateFile}.${randomUUID()}.tmp`;
        writeFileSync(temporary, JSON.stringify({ downloads: saved }));
        renameSync(temporary, stateFile);
      } catch {
        // Saving history is best effort.
      }
    };
    if (immediate) write();
    else saveTimer = setTimeout(write, 400);
  }

  function changed() {
    persist();
    onChange(list());
    const busy = [...records.values()].some(record => isActive(record) || (record.state === "queued" && !record.held));
    if (wasBusy && !busy) onQueueFinished();
    wasBusy = busy;
  }

  function folderFor(url, fileName) {
    const site = siteOfUrl(url);
    const rule = settings.siteFolders.find(item => site === item.site || site.endsWith(`.${item.site}`));
    if (rule?.folder) return rule.folder;
    return settings.sortByType ? join(downloadsDir, categoryOf(fileName)) : downloadsDir;
  }

  function reservePath(url, fileName) {
    const folder = folderFor(url, fileName);
    const path = uniqueSavePath(folder, fileName, candidate => reserved.has(candidate) || exists(candidate) || exists(`${candidate}.foxpart`));
    reserved.add(path);
    return path;
  }

  let seq = 0;
  function newRecord(fields) {
    const record = {
      id: randomUUID(), seq: seq++, kind: "fox", state: "queued", held: false, error: "", received: 0, total: -1, speed: 0,
      eta: null, resumable: false, connections: 0, createdAt: now(), finishedAt: null, partition: null, referrer: "",
      expired: false, refreshUntil: 0, httpStatus: null, sourceName: "", ...fields
    };
    records.set(record.id, record);
    return record;
  }

  function sample(record, state) {
    const time = now();
    record.received = state.received;
    record.total = state.total;
    record.connections = state.segments ? state.segments.filter(segment => segment.pos <= segment.end).length : 1;
    const last = record.lastSample;
    if (!last || time - last.time >= 500) {
      if (last) {
        const instant = ((record.received - last.received) / (time - last.time)) * 1000;
        record.speed = Math.max(0, Math.round(record.speed ? record.speed * 0.6 + instant * 0.4 : instant));
        record.eta = record.speed > 0 && record.total > 0 ? Math.round((record.total - record.received) / record.speed) : null;
      }
      record.lastSample = { time, received: record.received };
      onChange(list());
    }
  }

  async function start(record, preparedJob = null) {
    record.state = "starting";
    record.error = "";
    record.expired = false;
    record.httpStatus = null;
    changed();
    const fetchImpl = fetchFor(record.partition, record.referrer, record.via ?? null);
    const job = preparedJob ?? (record.kind === "hls"
      ? createHlsJob({ url: record.url, partPath: `${record.savePath}.foxpart`, fetchImpl, onProgress: state => sample(record, state) })
      : createDownloadJob({
        url: record.url, partPath: `${record.savePath}.foxpart`, fetchImpl,
        connections: settings.connections, limiter, state: record.jobState ?? null, onProgress: state => sample(record, state)
      }));
    jobs.set(record.id, job);
    record.job = job;
    try {
      const info = await job.prepare();
      record.resumable = info.resumable;
      record.total = info.total;
      record.jobState = info;
      // Streams learn their real file type (.ts or .mp4) only after reading the playlist.
      if (info.extension && extname(record.savePath).toLowerCase() !== info.extension) {
        reserved.delete(record.savePath);
        const renamed = `${record.fileName.slice(0, record.fileName.length - extname(record.fileName).length)}${info.extension}`;
        record.savePath = reservePath(record.url, renamed);
        record.fileName = basename(record.savePath);
      }
    } catch (error) {
      jobs.delete(record.id);
      record.state = record.state === "cancelled" ? "cancelled" : "failed";
      record.error = error.message;
      markIfExpired(record, error.status ?? statusFromMessage(error.message), record.received);
      changed();
      pump();
      return;
    }
    if (record.state !== "starting") return;
    record.state = "downloading";
    changed();
    let result;
    try {
      await mkdir(dirname(record.savePath), { recursive: true });
      result = await job.run(record.savePath);
    } catch (error) {
      result = { status: "failed", error: error.message, state: job.state() ?? record.jobState };
    }
    jobs.delete(record.id);
    record.job = null;
    record.jobState = result.state;
    record.speed = 0;
    record.eta = null;
    if (result.status === "completed") {
      record.state = "completed";
      record.refreshed = false;
      record.received = result.state.received;
      record.total = record.total > 0 ? record.total : record.received;
      record.finishedAt = now();
      reserved.delete(record.savePath);
      // The next download starts at once; "done" (which may open the file) waits for the mark.
      const finished = snapshot(record);
      void mark(record.savePath, record).then(() => onDone(finished));
    } else if (result.status === "restart") {
      // The file changed on the server: start over rather than join two versions.
      record.jobState = null;
      record.received = 0;
      record.state = "queued";
      if (record.refreshed) {
        record.refreshed = false;
        onNotice(`The new address has a newer ${record.fileName}, so Squelch is restarting it`);
      }
    } else if (result.status === "failed") {
      record.state = "failed";
      record.error = result.error;
      markIfExpired(record, result.httpStatus ?? statusFromMessage(result.error), result.state?.received ?? record.received);
    } else {
      record.state = result.status;
    }
    changed();
    pump();
  }

  // Starts queued downloads up to the simultaneous limit, oldest first.
  function pump() {
    const running = [...records.values()].filter(isActive).length;
    const waiting = [...records.values()].filter(record => record.state === "queued" && !record.held).sort((a, b) => a.seq - b.seq);
    for (const record of waiting.slice(0, Math.max(0, settings.maxConcurrent - running))) void start(record);
  }

  // via: the page frame that played the media ({ processId, routingId }), to download through it.
  function add({ url, referrer = "", partition = null, fileName = "", held = false, kind = "fox", isPrivate = false, via = null }) {
    let parsed;
    try { parsed = new URL(url); } catch { return null; }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const name = kind === "hls" ? safeFileName(`${(fileName || "video").replace(/\.[a-z0-9]{2,4}$/iu, "")}.mp4`) : nameFromUrl(parsed.href, fileName);
    const record = newRecord({ url: parsed.href, referrer, partition, fileName: name, sourceName: name, held, kind: kind === "hls" ? "hls" : "fox", private: isPrivate });
    if (via && Number.isInteger(via.processId) && Number.isInteger(via.routingId)) record.via = { processId: via.processId, routingId: via.routingId };
    record.savePath = reservePath(parsed.href, name);
    record.fileName = basename(record.savePath);
    changed();
    pump();
    return snapshot(record);
  }

  /**
   * Offers a download Chromium started to Squelch's engine. The item must already be paused by the
   * caller. Squelch takes over only when a fresh request returns the same file (size and type);
   * otherwise (one-time links, form posts) the caller resumes Chromium's download.
   */
  async function takeOver(item, { partition = null, referrer = "", url, savePath: reservedPath = null }) {
    const expectedTotal = item.getTotalBytes?.() ?? 0;
    const expectedMime = (item.getMimeType?.() ?? "").split(";")[0].trim().toLowerCase();
    const fileName = safeFileName(item.getFilename?.() || nameFromUrl(url));
    const savePath = reservedPath ?? reservePath(url, fileName);
    const job = createDownloadJob({
      url, partPath: `${savePath}.foxpart`, fetchImpl: fetchFor(partition, referrer), connections: settings.connections, limiter,
      onProgress: state => { const record = [...records.values()].find(entry => entry.job === job); if (record) sample(record, state); }
    });
    let info;
    try {
      info = await job.prepare();
    } catch {
      if (!reservedPath) reserved.delete(savePath);
      return false;
    }
    const sameSize = expectedTotal <= 0 || info.total === expectedTotal;
    const sameType = !expectedMime || !info.mime || info.mime === expectedMime;
    const htmlInstead = info.mime === "text/html" && expectedMime !== "text/html";
    if (!sameSize || !sameType || htmlInstead || item.getState?.() === "completed") {
      await job.discardProbe();
      if (!reservedPath) reserved.delete(savePath);
      return false;
    }
    const record = newRecord({ url, referrer, partition, fileName: basename(savePath), sourceName: fileName, savePath, total: info.total, resumable: info.resumable, jobState: info, private: partition === PRIVATE_PARTITION });
    record.job = job;
    void start(record, job);
    return snapshot(record);
  }

  // Fallback: a download Chromium keeps handling (not resumable by Squelch after a restart).
  // `stagedPath` is where Chromium writes while Squelch decided; the file moves into place when done.
  // Downloads run by another program (yt-dlp): listed with progress; cancelling calls `cancel`.
  function startExternal({ url = "", fileName, isPrivate = false, cancel = () => {} }) {
    const record = newRecord({ kind: "tool", state: "downloading", url, fileName, private: isPrivate, received: 0, total: -1 });
    record.cancel = cancel;
    changed();
    let lastPublished = 0;
    return {
      id: record.id,
      progress({ received, total, speed, eta, stage }) {
        if (record.state !== "downloading") return;
        record.received = Math.max(0, Number(received) || 0);
        record.total = Number(total) > 0 ? Number(total) : -1;
        record.speed = Math.max(0, Number(speed) || 0);
        record.eta = Number.isFinite(eta) ? eta : null;
        record.stage = stage ?? "";
        if (Date.now() - lastPublished > 400) {
          lastPublished = Date.now();
          changed();
        }
      },
      stage(text) {
        record.stage = text;
        changed();
      },
      done(savePath) {
        record.state = "completed";
        record.savePath = savePath;
        record.fileName = basename(savePath);
        record.received = record.total > 0 ? record.total : record.received;
        record.speed = 0;
        record.stage = "";
        record.finishedAt = now();
        void mark(savePath, record);
        changed();
      },
      fail(message) {
        if (record.state === "cancelled") return;
        record.state = "failed";
        record.error = String(message ?? "").slice(0, 300);
        record.speed = 0;
        changed();
      }
    };
  }

  // Files Squelch made itself (a converted image): written straight to the download folder and listed.
  async function saveBytes({ url = "", fileName, bytes, isPrivate = false }) {
    const savePath = reservePath(url, fileName);
    try {
      await mkdir(dirname(savePath), { recursive: true });
      await writeFile(savePath, bytes);
      await mark(savePath, { url, private: isPrivate });
    } finally {
      reserved.delete(savePath);
    }
    const record = newRecord({
      kind: "browser", state: "completed", savePath, fileName: basename(savePath), url, received: bytes.length, total: bytes.length,
      finishedAt: now(), private: isPrivate
    });
    changed();
    return { id: record.id, fileName: record.fileName, savePath };
  }

  function trackBrowserItem(item, savePath, { stagedPath = null, isPrivate = false } = {}) {
    reserved.add(savePath);
    if (!stagedPath) item.setSavePath(savePath);
    const record = newRecord({ kind: "browser", state: "downloading", item, savePath, fileName: basename(savePath), url: item.getURL?.() ?? "", total: item.getTotalBytes?.() ?? -1, private: isPrivate });
    item.on("updated", (_event, state) => {
      record.state = state === "interrupted" ? "failed" : item.isPaused?.() ? "paused" : "downloading";
      sample(record, { received: item.getReceivedBytes?.() ?? 0, total: item.getTotalBytes?.() ?? -1 });
      changed();
    });
    item.once("done", async (_event, state) => {
      let finalState = state === "completed" ? "completed" : state === "cancelled" ? "cancelled" : "failed";
      record.received = item.getReceivedBytes?.() ?? record.received;
      record.speed = 0;
      if (finalState === "completed" && stagedPath) {
        try {
          await mkdir(dirname(savePath), { recursive: true });
          await rename(stagedPath, savePath).catch(async () => {
            // Different drives: copy, then remove the staged file.
            await copyFile(stagedPath, savePath);
            await rm(stagedPath, { force: true });
          });
        } catch (error) {
          finalState = "failed";
          record.error = error.message;
        }
      }
      // Marked finished only once the file is where the list says it is.
      record.state = finalState;
      record.finishedAt = now();
      reserved.delete(savePath);
      changed();
      if (record.state === "completed") onDone(snapshot(record));
    });
    changed();
    return snapshot(record);
  }

  // A refused link (403/410, or a 404 after it had started) is "expired": the download keeps its
  // bytes and can take a fresh address.
  function markIfExpired(record, httpStatus, received) {
    record.httpStatus = httpStatus ?? null;
    record.expired = record.kind === "fox" && isExpiredLink({ httpStatus, received });
    if (!record.expired) record.refreshUntil = 0;
  }

  const expiryTimers = new Map();

  /** "Refresh address": for the next 5 minutes, a matching download that starts supplies the new link. */
  function armRefresh(id) {
    const record = records.get(id);
    if (!record || record.kind !== "fox" || record.state !== "failed" || !record.expired) return null;
    record.refreshUntil = now() + REFRESH_WINDOW_MS;
    clearTimeout(expiryTimers.get(id));
    // When the time is up the item simply goes back to offering "Refresh address".
    const timer = setTimeout(() => { expiryTimers.delete(id); changed(); }, REFRESH_WINDOW_MS + 100);
    timer.unref?.();
    expiryTimers.set(id, timer);
    changed();
    return snapshot(record);
  }

  /**
   * Offers a download that is about to start. If it stands in for one waiting for a fresh address
   * (same file name, or the same known size) its address is swapped into that record, which carries
   * on from the bytes already on disk when the server supports ranges, or starts over when not.
   * Returns { download, restarted } or null when nothing matches.
   */
  function catchRefresh({ url, fileName = "", total = -1, referrer = "", partition = null, isPrivate = partition === PRIVATE_PARTITION }) {
    let parsed;
    try { parsed = new URL(url); } catch { return null; }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const incoming = { fileName: fileName ? safeFileName(fileName) : nameFromUrl(parsed.href), total: Number(total) > 0 ? Number(total) : -1 };
    const record = [...records.values()]
      .filter(entry => entry.kind === "fox" && entry.state === "failed" && entry.expired && entry.refreshUntil > now() &&
        entry.partition === partition && entry.private === isPrivate)
      .sort((a, b) => a.refreshUntil - b.refreshUntil)
      .find(entry => matchesRefresh({ names: [entry.fileName, entry.sourceName], total: entry.total, until: entry.refreshUntil }, incoming, now()));
    if (!record) return null;
    clearTimeout(expiryTimers.get(record.id));
    expiryTimers.delete(record.id);
    const resumes = record.resumable && record.received > 0 && Boolean(record.jobState?.segments?.length);
    const restarted = !resumes && record.received > 0;
    record.url = parsed.href;
    if (referrer) record.referrer = referrer;
    record.partition = partition;
    if (resumes) record.jobState = { ...record.jobState, url: parsed.href, finalUrl: parsed.href };
    else {
      record.jobState = null;
      record.received = 0;
    }
    record.refreshed = resumes;
    record.expired = false;
    record.refreshUntil = 0;
    record.error = "";
    record.httpStatus = null;
    record.held = false;
    record.state = "queued";
    changed();
    pump();
    return { download: snapshot(record), restarted };
  }

  function act(id, action) {
    const record = records.get(id);
    if (!record) return false;
    if (record.kind === "tool") {
      if (action === "cancel" && record.state === "downloading") {
        record.state = "cancelled";
        record.speed = 0;
        record.cancel?.();
      } else if (action === "remove" && record.state !== "downloading") records.delete(id);
      else return false;
      changed();
      return true;
    }
    if (record.kind === "browser") {
      const item = record.item;
      if (action === "pause" && record.state === "downloading") item?.pause();
      else if (action === "resume" && item?.canResume?.()) item.resume();
      else if (action === "cancel" && !["completed", "cancelled"].includes(record.state)) item?.cancel();
      else if (action === "remove" && !isActive(record)) records.delete(id);
      else return false;
      changed();
      return true;
    }
    if (action === "pause") {
      if (record.state === "queued") record.state = "paused";
      else if (isActive(record)) jobs.get(id)?.pause();
      else return false;
    } else if (action === "resume" || action === "retry") {
      if (!["paused", "failed", "cancelled"].includes(record.state) && !(record.state === "queued" && record.held)) return false;
      if (record.state === "cancelled" || !record.resumable) {
        record.jobState = null;
        record.received = 0;
      }
      if (record.state === "cancelled") {
        record.savePath = reservePath(record.url, record.fileName);
        record.fileName = basename(record.savePath);
      }
      record.state = "queued";
      record.held = false;
    } else if (action === "cancel") {
      if (["completed", "cancelled"].includes(record.state)) return false;
      const job = jobs.get(id);
      record.state = "cancelled";
      if (job) void job.cancel();
      reserved.delete(record.savePath);
    } else if (action === "remove") {
      if (isActive(record)) return false;
      records.delete(id);
    } else {
      return false;
    }
    changed();
    pump();
    return true;
  }

  function load() {
    if (!stateFile) return;
    try {
      const saved = JSON.parse(readFileSync(stateFile, "utf8"));
      for (const entry of Array.isArray(saved?.downloads) ? saved.downloads : []) {
        if (!entry?.id || typeof entry.url !== "string" || typeof entry.savePath !== "string") continue;
        const record = { ...entry, seq: seq++, speed: 0, eta: null, connections: 0, job: null };
        // Unfinished downloads come back paused; resumable ones continue automatically.
        if (["downloading", "starting"].includes(record.state)) record.state = record.resumable ? "queued" : "paused";
        records.set(record.id, record);
        if (record.state !== "completed") reserved.add(record.savePath);
      }
    } catch {
      // No saved downloads yet.
    }
    changed();
    pump();
  }

  return {
    add,
    armRefresh,
    catchRefresh,
    takeOver,
    trackBrowserItem,
    saveBytes,
    startExternal,
    folderFor,
    act,
    list,
    load,
    pauseAll() {
      for (const record of records.values()) if (record.kind !== "browser" && (isActive(record) || record.state === "queued")) act(record.id, "pause");
    },
    resumeAll() {
      for (const record of records.values()) if (record.kind !== "browser" && ["paused", "failed"].includes(record.state)) act(record.id, "resume");
    },
    startQueue() {
      for (const record of records.values()) if (record.state === "queued" && record.held) record.held = false;
      changed();
      pump();
    },
    configure(next = {}) {
      settings = { ...settings, ...next };
      limiter.setRate(settings.speedLimit);
      pump();
      return { ...settings };
    },
    settings: () => ({ ...settings }),
    reservePath,
    savePathFor: id => (records.get(id)?.state === "completed" ? records.get(id).savePath : null),
    clearFinished() {
      for (const [id, record] of records) if (["completed", "cancelled", "failed"].includes(record.state)) records.delete(id);
      changed();
    },
    activeCount: () => [...records.values()].filter(isActive).length,
    flush: () => {
      // Record where each running download is so it resumes after a restart.
      for (const [id, job] of jobs) { const record = records.get(id); if (record) record.jobState = job.state() ?? record.jobState; }
      persist({ now: true });
    }
  };
}
