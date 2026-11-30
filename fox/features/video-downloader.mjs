// "Download video from this page" for (almost) any site, through yt-dlp + FFmpeg (see ../ytdlp.mjs).
// The tools are fetched on first use after you agree, checked against their published SHA-256
// sums, and kept up to date. Downloads show in Squelch's download list with progress and Cancel.
import {
  TOOLS, canTryDownload, checksumFor, downloadArgs, friendlyError, inspectArgs, isDrmSite, netscapeCookies, parseCaptions, parseLine,
  pickCaptionFile, summarizeInfo, transcriptArgs, transcriptText
} from "../ytdlp.mjs";
import { runCommand, tarPath } from "../updater.mjs";
import { app, dialog, ipcMain, net } from "electron";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getDomain } from "tldts";

import { ctx } from "../app-context.mjs";

const UPDATE_EVERY_MS = 3 * 24 * 60 * 60 * 1000;
const toolsDir = () => join(app.getPath("userData"), "tools");
const ytdlpPath = () => process.env.FOX_YTDLP_PATH || join(toolsDir(), "yt-dlp.exe");
const ffmpegDir = () => process.env.FOX_FFMPEG_DIR || join(toolsDir(), "ffmpeg", "bin");
let installing = null;
// yt-dlp runs Squelch itself as its JavaScript runtime (Electron in Node mode).
const TOOL_ENV = () => ({ ...process.env, PYTHONIOENCODING: "utf-8", ELECTRON_RUN_AS_NODE: "1" });
const running = new Map(); // download id -> child process
// Started by registerVideoDownloader, not at import: main.mjs imports this module before it picks
// the profile folder, and userData must not be read before then (see user-data.mjs).
let cookieSweep = null;

// A previous crash may have skipped per-run cleanup. Never recurse or remove tools.
export async function sweepCookieFiles(folder = toolsDir()) {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  await Promise.all(entries
    .filter(entry => entry.isFile() && /^cookies-.*\.txt$/u.test(entry.name))
    .map(entry => rm(join(folder, entry.name), { force: true }).catch(() => {})));
}

export const toolsReady = ({ ffmpeg = true } = {}) => existsSync(ytdlpPath()) && (!ffmpeg || existsSync(join(ffmpegDir(), "ffmpeg.exe")));

async function fetchVerified(tool, onProgress) {
  const sums = await (await net.fetch(tool.sums)).text();
  const expected = checksumFor(sums, tool.file);
  if (!expected) throw new Error(`No published checksum for ${tool.file}.`);
  const response = await net.fetch(tool.url);
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${tool.file}.`);
  const total = Number(response.headers.get("content-length")) || tool.approxMb * 1024 * 1024;
  const chunks = [];
  let received = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    received += value.length;
    onProgress?.(received, total);
  }
  const bytes = Buffer.concat(chunks);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected) throw new Error(`${tool.file} didn't match its published checksum, so it wasn't used.`);
  return bytes;
}

// Gets yt-dlp (and FFmpeg, unless only captions are needed), after asking. False if the person said no.
export function ensureTools(parent, { ffmpeg = true } = {}) {
  if (toolsReady({ ffmpeg })) return Promise.resolve(true);
  if (installing) return installing.then(() => ensureTools(parent, { ffmpeg }));
  installing = (async () => {
    const choice = await dialog.showMessageBox(parent, ffmpeg ? {
      type: "question",
      title: "Video downloader",
      message: "Get the video downloader?",
      detail: `To download video and audio from almost any site, Squelch uses yt-dlp (${TOOLS.ytdlp.approxMb} MB) and FFmpeg (${TOOLS.ffmpeg.approxMb} MB), free open-source tools. They're downloaded once from their official GitHub releases and checked against their published checksums.\n\nDRM-protected services (Netflix, Disney+, Spotify…) can't be downloaded. Only download what you have the right to save.`,
      buttons: ["Download tools", "Cancel"],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    } : {
      type: "question",
      title: "Fact-check videos",
      message: "Get the caption reader for videos?",
      detail: `To fact-check what's said in a video, Squelch reads its captions (including YouTube's automatic ones) with yt-dlp (${TOOLS.ytdlp.approxMb} MB), a free open-source tool. It's downloaded once from its official GitHub release and checked against its published checksum. The same tool powers Squelch's video downloader.`,
      buttons: ["Get it", "Cancel"],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
    if (choice.response !== 0) return false;
    await mkdir(toolsDir(), { recursive: true });
    const report = label => (received, total) => ctx.toast?.(`Getting ${label}… ${Math.min(99, Math.round((received / total) * 100))}%`);
    let lastToast = 0;
    const throttled = label => (received, total) => {
      if (Date.now() - lastToast < 1500) return;
      lastToast = Date.now();
      report(label)(received, total);
    };
    if (!existsSync(ytdlpPath())) {
      const bytes = await fetchVerified(TOOLS.ytdlp, throttled("yt-dlp"));
      await writeFile(`${ytdlpPath()}.new`, bytes);
      await rename(`${ytdlpPath()}.new`, ytdlpPath());
    }
    if (ffmpeg && !existsSync(join(ffmpegDir(), "ffmpeg.exe"))) {
      const zip = join(toolsDir(), "ffmpeg.zip");
      const staging = join(toolsDir(), "ffmpeg-staging");
      await writeFile(zip, await fetchVerified(TOOLS.ffmpeg, throttled("FFmpeg")));
      await rm(staging, { recursive: true, force: true });
      await mkdir(staging, { recursive: true });
      try {
        await runCommand(tarPath(), ["-xf", zip, "-C", staging]);
      } finally {
        await rm(zip, { force: true });
      }
      const [top] = await readdir(staging);
      await rm(join(toolsDir(), "ffmpeg"), { recursive: true, force: true });
      await mkdir(join(toolsDir(), "ffmpeg"), { recursive: true });
      await rename(join(staging, top, "bin"), ffmpegDir());
      await rm(staging, { recursive: true, force: true });
    }
    ctx.toast?.(ffmpeg ? "Video downloader ready" : "Caption reader ready");
    return true;
  })().finally(() => { installing = null; });
  return installing;
}

// yt-dlp updates often to keep up with sites; it checks its own download's signature.
async function updateYtdlp() {
  if (!existsSync(ytdlpPath()) || process.env.FOX_YTDLP_PATH) return;
  try {
    const info = await stat(ytdlpPath());
    if (Date.now() - info.mtimeMs < UPDATE_EVERY_MS) return;
    await runCommand(ytdlpPath(), ["-U"], { timeout: 120_000 });
  } catch {
    // Offline or GitHub unreachable: try again another day.
  }
}

// A temporary cookie file for the page's site, so signed-in videos work; deleted after the run.
export async function cookieFileFor(contents, url) {
  let file = null;
  try {
    await cookieSweep;
    const host = new URL(url).hostname.toLowerCase();
    const site = getDomain(host, { allowPrivateDomains: true });
    const cookies = (await contents.session.cookies.get({})).filter(cookie => {
      const raw = String(cookie.domain ?? "").toLowerCase();
      const domain = raw.replace(/^\./u, "");
      if (!domain) return false;
      // Host-only cookies never follow parent or sibling site matching.
      if (!raw.startsWith(".")) return host === domain;
      return host === domain || Boolean(site && getDomain(domain, { allowPrivateDomains: true }) === site);
    });
    if (!cookies.length) return null;
    file = join(toolsDir(), `cookies-${randomUUID()}.txt`);
    await writeFile(file, netscapeCookies(cookies), { mode: 0o600 });
    return file;
  } catch {
    if (file) await rm(file, { force: true }).catch(() => {});
    return null;
  }
}

function run(args, { timeout = 90_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(ytdlpPath(), args, { windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024, env: TOOL_ENV() }, (error, stdout, stderr) => {
      if (error) reject(new Error(friendlyError(stderr || error.message)));
      else resolve(stdout);
    });
  });
}

function pageOf(tabId) {
  const view = ctx.tabManager.getTabViews().find(item => item.id === tabId)?.view;
  return view?.webContents ?? null;
}

// What can be downloaded from the page (or a link): title, thumbnail and quality choices.
export async function inspectVideo(tabId, url = null) {
  const contents = pageOf(tabId);
  const target = url || contents?.getURL();
  if (!contents || !target || !canTryDownload(target)) {
    return { error: isDrmSite(target ?? "") ? "This service is DRM-protected, so its videos can't be downloaded." : "Open a web page with a video first." };
  }
  if (!(await ensureTools(ctx.fox.window))) return { cancelled: true };
  void updateYtdlp();
  const cookiesFile = await cookieFileFor(contents, target);
  try {
    const info = JSON.parse(await run(inspectArgs({ url: target, cookiesFile, jsRuntime: process.execPath })));
    return { url: target, ...summarizeInfo(info) };
  } catch (error) {
    return { error: error.message };
  } finally {
    if (cookiesFile) await rm(cookiesFile, { force: true });
  }
}

export async function downloadVideo(tabId, url, choice, title = "") {
  const contents = pageOf(tabId);
  if (!contents || !canTryDownload(url) || !/^(best|mp3|h\d{3,4})$/u.test(choice)) return false;
  if (!(await ensureTools(ctx.fox.window))) return false;
  const isPrivate = Boolean(ctx.isPrivateTab?.(tabId));
  const folder = ctx.downloadManager.folderFor(url, choice === "mp3" ? "audio.mp3" : "video.mp4");
  await mkdir(folder, { recursive: true });
  const cookiesFile = await cookieFileFor(contents, url);
  const args = downloadArgs({ url, choice, folder, ffmpegDir: ffmpegDir(), cookiesFile, jsRuntime: process.execPath });
  const child = spawn(ytdlpPath(), args, { windowsHide: true, env: TOOL_ENV() });
  const record = ctx.downloadManager.startExternal({
    url,
    fileName: `${(title || "Video").slice(0, 120)}.${choice === "mp3" ? "mp3" : "mp4"}`,
    isPrivate,
    // yt-dlp may be running FFmpeg: end the whole process tree.
    cancel: () => { if (child.pid) execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {}); }
  });
  running.set(record.id, child);
  ctx.toast?.(`Downloading ${title || "video"}`);
  let finalPath = null;
  let stderr = "";
  // Progress can arrive on either stream, depending on yt-dlp's quiet mode.
  const readLines = stream => {
    let buffer = "";
    stream.setEncoding("utf8");
    stream.on("data", chunk => {
      if (stream === child.stderr) stderr = (stderr + chunk).slice(-8000);
      buffer += chunk;
      const lines = buffer.split(/\r?\n/u);
      buffer = lines.pop();
      for (const line of lines) {
        const parsed = parseLine(line);
        if (parsed?.type === "progress") record.progress(parsed);
        else if (parsed?.type === "stage") record.stage(parsed.stage);
        else if (parsed?.type === "file") finalPath = parsed.path;
      }
    });
  };
  readLines(child.stdout);
  readLines(child.stderr);
  child.on("close", async code => {
    running.delete(record.id);
    if (cookiesFile) await rm(cookiesFile, { force: true }).catch(() => {});
    if (code === 0 && finalPath && existsSync(finalPath)) {
      record.done(finalPath);
      ctx.toast?.(`Downloaded ${finalPath.split(/[\\/]/u).pop()}`);
    } else {
      record.fail(friendlyError(stderr));
    }
  });
  return true;
}

// The transcript of the video on a page (its captions, or the site's automatic captions).
export async function fetchTranscript(contents, url) {
  if (!canTryDownload(url)) throw new Error("This service is DRM-protected, so Squelch can't read its videos.");
  if (!(await ensureTools(ctx.fox.window, { ffmpeg: false }))) return null;
  void updateYtdlp();
  const folder = join(toolsDir(), `captions-${randomUUID()}`);
  await mkdir(folder, { recursive: true });
  const cookiesFile = await cookieFileFor(contents, url);
  try {
    const output = await run(transcriptArgs({ url, folder, cookiesFile, jsRuntime: process.execPath }), { timeout: 120_000 }).catch(async error => {
      // Some caption languages can fail (rate limits) while others were saved.
      if (pickCaptionFile(await readdir(folder).catch(() => []))) return "";
      throw error;
    });
    const infoLine = String(output).split(/\r?\n/u).find(line => line.startsWith("FOXINFO "));
    let info = {};
    try { info = infoLine ? JSON.parse(infoLine.slice(8)) : {}; } catch { info = {}; }
    const file = pickCaptionFile(await readdir(folder), info.language ?? "");
    if (!file) throw new Error("This video has no captions (not even automatic ones), so there's nothing Squelch can read to check.");
    const cues = parseCaptions(await readFile(join(folder, file), "utf8"));
    if (!cues.length) throw new Error("This video's captions are empty.");
    return {
      title: String(info.title ?? contents.getTitle()).slice(0, 300),
      channel: String(info.channel ?? info.uploader ?? "").slice(0, 120),
      duration: Number(info.duration) || null,
      text: transcriptText(cues)
    };
  } finally {
    if (cookiesFile) await rm(cookiesFile, { force: true }).catch(() => {});
    await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

export function registerVideoDownloader() {
  cookieSweep ??= sweepCookieFiles();
  ipcMain.handle("fox:video:inspect", (event, { tabId, url } = {}) => (ctx.fromUi(event) ? inspectVideo(String(tabId ?? ""), typeof url === "string" ? url : null) : null));
  ipcMain.handle("fox:video:download", (event, { tabId, url, choice, title } = {}) =>
    (ctx.fromUi(event) && typeof url === "string" ? downloadVideo(String(tabId ?? ""), url, String(choice ?? ""), String(title ?? "")) : false));
}

export function stopVideoDownloads() {
  for (const child of running.values()) if (child.pid) execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
}

