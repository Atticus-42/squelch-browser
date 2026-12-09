// Fact check (see ../factcheck.mjs): the shield-check button on article and video pages, "Fact-check
// this page" and "Is this true?" on selected text open a fact-check panel on the page. Uses your own
// Anthropic API key, kept encrypted with Windows' data protection.
import { DEFAULT_MODEL, FACTCHECK_MODELS, clockOf, nextPart, runFactCheck, transcriptParts, validModel } from "../factcheck.mjs";
import { fetchTranscript } from "./video-downloader.mjs";
import { isVideoPageUrl, isVideoSite } from "../ytdlp.mjs";
import { app, ipcMain, net, safeStorage } from "electron";
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { ctx } from "../app-context.mjs";
import { isFromPage } from "../ipc-guard.mjs";

const FACTCHECK_PAGE = () => pathToFileURL(join(ctx.here, "ui", "factcheck.html")).href;
const configFile = () => join(app.getPath("userData"), "factcheck.json");
const checks = new Map(); // token -> { status, stage, article, result, error, ... }
const MAX_KEPT = 20;
const MODEL_NAMES = Object.fromEntries(FACTCHECK_MODELS.map(model => [model.id, model.name.replace(/ \(.*\)$/u, "")]));
let keySaved = false;

// Whether fact check can run (a key is saved): the address-bar button only shows then.
export const factCheckReady = () => keySaved;
export async function loadFactCheckState() {
  keySaved = Boolean((await loadConfig()).encryptedKey);
}

async function loadConfig() {
  try {
    return JSON.parse(await readFile(configFile(), "utf8"));
  } catch {
    return {};
  }
}

async function saveConfig(config) {
  const temporary = `${configFile()}.tmp`;
  await writeFile(temporary, JSON.stringify(config), { mode: 0o600 });
  await rename(temporary, configFile());
  keySaved = Boolean(config.encryptedKey);
  void ctx.publishBrowserState?.();
}

async function apiKey() {
  const config = await loadConfig();
  if (!config.encryptedKey || !safeStorage.isEncryptionAvailable()) return "";
  try {
    return safeStorage.decryptString(Buffer.from(config.encryptedKey, "base64"));
  } catch {
    return "";
  }
}

async function settingsView() {
  const config = await loadConfig();
  return { hasKey: Boolean(config.encryptedKey), model: validModel(config.model ?? DEFAULT_MODEL), models: FACTCHECK_MODELS };
}

function remember(token, entry) {
  checks.set(token, entry);
  while (checks.size > MAX_KEPT) checks.delete(checks.keys().next().value);
}

async function run(token) {
  const entry = checks.get(token);
  if (!entry) return;
  Object.assign(entry, { status: "running", stage: "Starting…", error: "", result: null, text: "", sources: [], startedAt: Date.now() });
  try {
    const config = await loadConfig();
    const out = await runFactCheck({
      apiKey: await apiKey(),
      model: config.model,
      article: entry.article,
      today: new Date().toISOString().slice(0, 10),
      fetchImpl: (url, options) => net.fetch(url, options),
      onStage: stage => { entry.stage = stage; },
      ...(process.env.FOX_ANTHROPIC_URL ? { apiUrl: process.env.FOX_ANTHROPIC_URL } : {})
    });
    Object.assign(entry, { status: "done", ...out, model: validModel(config.model), finishedAt: Date.now() });
  } catch (error) {
    Object.assign(entry, { status: "error", error: String(error?.message ?? error).slice(0, 400) });
  }
}

// Video pages are checked by what's said (their captions), not by the page around the player.
export async function isVideoPage(contents) {
  const url = contents?.getURL() ?? "";
  if (isVideoPageUrl(url)) return true;
  if (isVideoSite(url)) return false;
  // Elsewhere: a page built around a video, not an article that happens to embed one.
  return contents.executeJavaScriptInIsolatedWorld(1005, [{ code: "Boolean(document.querySelector('video')) && document.body.innerText.length < 3000" }]).catch(() => false);
}

// Fact check runs in a panel on the page itself (a window on the tab), like InTruth: articles get
// their claims highlighted; videos are checked part by part just ahead of where you're watching,
// with a label on the video as each claim comes up. "Report" opens the full results in a tab.
const sessions = new Map(); // web contents id -> the check running in that page
const send = (contents, message) => { if (!contents.isDestroyed()) contents.send("fox:factcheck", message); };

async function ask(article, onStage) {
  const config = await loadConfig();
  const out = await runFactCheck({
    apiKey: await apiKey(),
    model: config.model,
    article,
    today: new Date().toISOString().slice(0, 10),
    fetchImpl: (url, options) => net.fetch(url, options),
    onStage,
    ...(process.env.FOX_ANTHROPIC_URL ? { apiUrl: process.env.FOX_ANTHROPIC_URL } : {})
  });
  return { ...out, model: validModel(config.model) };
}

function stopSession(contents) {
  const session = sessions.get(contents.id);
  if (session) session.stopped = true;
  sessions.delete(contents.id);
}

function openReport(token, contents) {
  if (!checks.has(token)) return;
  const tabId = ctx.tabManager.getTabIdForWebContents(contents);
  const newId = ctx.tabManager.createTab(undefined, { openerId: tabId ?? undefined });
  const target = ctx.tabManager.getTabViews().find(item => item.id === newId)?.view?.webContents;
  void target?.loadURL(`${FACTCHECK_PAGE()}#${token}`);
}

// Articles and selected claims: one check, shown in the panel when it's done.
async function checkOnce(contents, article, token) {
  const session = { contents, token, stopped: false };
  sessions.set(contents.id, session);
  remember(token, { article: { ...article }, status: "running", stage: "Starting…", sourceContentsId: contents.id, startedAt: Date.now() });
  const entry = checks.get(token);
  try {
    const out = await ask(article, stage => {
      entry.stage = stage;
      if (!session.stopped) send(contents, { type: "status", text: stage });
    });
    Object.assign(entry, { status: "done", ...out, finishedAt: Date.now() });
    if (session.stopped) return;
    if (out.result) {
      send(contents, { type: "overall", overall: out.result.overall, notes: out.result.notes });
      send(contents, { type: "claims", claims: out.result.claims });
      send(contents, { type: "status", busy: false, text: `Checked ${out.result.claims.length} claim${out.result.claims.length === 1 ? "" : "s"} with ${out.searches} web search${out.searches === 1 ? "" : "es"} (${MODEL_NAMES[out.model] ?? "Claude"})` });
    } else {
      send(contents, { type: "error", text: "Claude answered in an unexpected shape — open the Report to read it." });
    }
  } catch (error) {
    Object.assign(entry, { status: "error", error: String(error?.message ?? error).slice(0, 400) });
    if (!session.stopped) send(contents, { type: "error", text: entry.error });
  }
}

// Videos: check the part being watched, then the next ones as playback gets close to them.
async function pump(session) {
  if (session.busy || session.stopped) return;
  const part = nextPart(session.parts, session.done, session.currentTime) ?? session.captionParts.shift();
  if (!part) {
    const finished = session.parts.length && session.done.size === session.parts.length;
    send(session.contents, { type: "status", busy: false, text: finished
      ? `Checked the whole video: ${session.claims.length} claim${session.claims.length === 1 ? "" : "s"}`
      : session.parts.length ? "Following along — Squelch checks each part shortly before you reach it" : "Listening to the captions…" });
    return;
  }
  session.busy = true;
  if (Number.isInteger(part.index)) session.done.add(part.index);
  const from = clockOf(part.start);
  const to = clockOf(part.end);
  send(session.contents, { type: "status", text: `Checking ${from}–${to}…` });
  const entry = checks.get(session.token);
  try {
    const out = await ask({ kind: "video-part", ...session.meta, text: part.text, from, to, earlier: session.claims.map(claim => claim.claim) }, () => {});
    if (session.stopped) return;
    const found = (out.result?.claims ?? []).filter(claim => claim.claim);
    session.claims.push(...found);
    session.searches += out.searches;
    if (entry) {
      Object.assign(entry, {
        status: "done", model: out.model, searches: session.searches, finishedAt: Date.now(),
        sources: [...(entry.sources ?? []), ...out.sources].slice(0, 60),
        result: { overall: { verdict: "can't tell", summary: `Checked while watching, up to ${to}.` }, claims: [...session.claims], notes: [] }
      });
    }
    if (found.length) send(session.contents, { type: "claims", claims: found });
  } catch (error) {
    const message = String(error?.message ?? error).slice(0, 300);
    send(session.contents, { type: "error", text: message });
    if (/API key/u.test(message)) session.stopped = true;
  } finally {
    session.busy = false;
  }
  void pump(session);
}

async function checkVideo(contents, url, token) {
  const session = { contents, token, stopped: false, busy: false, parts: [], done: new Set(), captionParts: [], claims: [], searches: 0, currentTime: 0, meta: { title: contents.getTitle(), site: "", url } };
  sessions.set(contents.id, session);
  remember(token, { article: { kind: "video", title: contents.getTitle(), site: "", url, text: "" }, status: "running", stage: "Starting…", sourceContentsId: contents.id, startedAt: Date.now() });
  send(contents, { type: "status", text: "Reading the video's captions…" });
  let transcript = null;
  try {
    transcript = await fetchTranscript(contents, url);
  } catch (error) {
    // Live streams (and videos whose captions only appear on screen): read them as they're shown.
    if (session.stopped) return;
    send(contents, { type: "captions" });
    send(contents, { type: "status", busy: false, text: `${String(error?.message ?? error).slice(0, 160)} If captions show on the video, turn them on (CC) and Squelch checks what's said as it's said.` });
    return;
  }
  if (session.stopped) return;
  if (!transcript) {
    send(contents, { type: "error", text: "Checking videos needs the caption reader (yt-dlp)." });
    return;
  }
  session.meta = { title: transcript.title, site: transcript.channel, url };
  Object.assign(checks.get(token).article, { title: transcript.title, site: transcript.channel, text: transcript.text });
  session.parts = transcriptParts(transcript.text);
  session.currentTime = Number(await contents.executeJavaScriptInIsolatedWorld(1005, [{ code: "(() => { const v = [...document.querySelectorAll('video')].sort((a, b) => b.clientWidth - a.clientWidth)[0]; return v ? v.currentTime : 0; })()" }]).catch(() => 0)) || 0;
  void pump(session);
}

// tabId: the page to check; claim: selected text ("Is this true?"), otherwise the whole article or video.
export async function startFactCheck(tabId, { claim = "" } = {}) {
  const view = ctx.tabManager.getTabViews().find(item => item.id === tabId)?.view;
  const contents = view?.webContents;
  const url = contents?.getURL() ?? "";
  if (!contents || !/^https?:/u.test(url)) {
    ctx.toast?.("Fact check works on web pages");
    return false;
  }
  if (!(await settingsView()).hasKey) {
    ctx.toast?.("Add your Anthropic API key to use fact check");
    ctx.openSettingsWindow("factcheck");
    return false;
  }
  stopSession(contents);
  watchNavigation(contents);
  const token = randomUUID();
  if (claim) {
    send(contents, { type: "open", mode: "article" });
    send(contents, { type: "status", text: "Checking the selected claim…" });
    void checkOnce(contents, { kind: "claim", text: String(claim).slice(0, 4000), url, title: contents.getTitle() }, token);
    return true;
  }
  if (await isVideoPage(contents)) {
    send(contents, { type: "open", mode: "video" });
    void checkVideo(contents, url, token);
    return true;
  }
  const found = await ctx.extractArticle(contents);
  const text = found?.text || await contents.executeJavaScriptInIsolatedWorld(1005, [{ code: "document.body ? document.body.innerText.slice(0, 60000) : ''" }]).catch(() => "");
  if (!String(text).trim()) {
    ctx.toast?.("There's no text on this page to check");
    return false;
  }
  let site = found?.siteName || "";
  try { site ||= new URL(url).hostname; } catch { /* keep empty */ }
  send(contents, { type: "open", mode: "article" });
  send(contents, { type: "status", text: "Reading the article and picking the claims to check…" });
  void checkOnce(contents, { kind: "article", title: found?.title || contents.getTitle(), site, url, text }, token);
  return true;
}

// Leaving the page ends its check (the panel goes with the page anyway).
const watched = new WeakSet();
function watchNavigation(contents) {
  if (watched.has(contents)) return;
  watched.add(contents);
  contents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) stopSession(contents);
  });
  contents.on("destroyed", () => sessions.delete(contents.id));
}

export function registerFactCheck() {
  const fromPage = event => isFromPage(event, FACTCHECK_PAGE());
  ipcMain.handle("fox:factcheck:get", (event, token) => {
    if (!fromPage(event)) return null;
    const entry = checks.get(token);
    if (!entry) return { status: "missing" };
    const { article, sourceContentsId, ...visible } = entry;
    return { ...visible, article: { kind: article.kind, title: article.title, site: article.site, url: article.url, claim: article.kind === "claim" ? article.text : "" } };
  });
  ipcMain.handle("fox:factcheck:retry", (event, token) => {
    if (!fromPage(event) || !checks.has(token) || checks.get(token).status === "running") return false;
    void run(token);
    return true;
  });
  // A claim's timestamp: play the video from there in its own tab.
  ipcMain.handle("fox:factcheck:seek", async (event, { token, at } = {}) => {
    if (!fromPage(event) || !checks.has(token) || !/^\d{1,2}(:\d{2}){1,2}$/u.test(String(at))) return false;
    const seconds = String(at).split(":").reduce((total, part) => total * 60 + Number(part), 0);
    const entry = checks.get(token);
    const found = ctx.tabManager.getTabViews().find(item => item.view.webContents.id === entry.sourceContentsId);
    if (!found || found.view.webContents.isDestroyed()) return false;
    ctx.tabManager.activateTab(found.id);
    await found.view.webContents.executeJavaScriptInIsolatedWorld(1005, [{ code: `(() => { const video = document.querySelector("video"); if (!video) return false; video.currentTime = ${seconds}; void video.play(); return true; })()` }]).catch(() => false);
    return true;
  });
  // The panel on the page: playback position, captions read from the screen, Report, close.
  ipcMain.on("fox:factcheck:page", (event, message = {}) => {
    const session = sessions.get(event.sender.id);
    if (!session || event.senderFrame !== event.sender.mainFrame) return;
    if (message.type === "time" && Number.isFinite(message.t)) {
      session.currentTime = message.t;
      void pump(session);
    } else if (message.type === "captions" && Array.isArray(message.lines) && session.captionParts) {
      const lines = message.lines.filter(line => Number.isFinite(line?.t) && typeof line.text === "string").slice(0, 400);
      if (lines.length) {
        session.captionParts.push({ start: lines[0].t, end: lines.at(-1).t, text: lines.map(line => `[${clockOf(line.t)}] ${line.text.slice(0, 500)}`).join("\n") });
        void pump(session);
      }
    } else if (message.type === "report") {
      openReport(session.token, event.sender);
    } else if (message.type === "close") {
      stopSession(event.sender);
    }
  });
  ipcMain.handle("fox:factcheck:settings", event => {
    if (!fromPage(event)) return false;
    ctx.openSettingsWindow("factcheck");
    return true;
  });
  ctx.loginSetting("fox:settings:factcheck:get", async () => ({ factcheck: await settingsView() }));
  ctx.loginSetting("fox:settings:factcheck:key", async input => {
    const key = String(input.key ?? "").trim();
    if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/u.test(key)) throw new Error("That doesn't look like an Anthropic API key (it starts with sk-ant-).");
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows can't protect the key on this PC.");
    const config = await loadConfig();
    await saveConfig({ ...config, encryptedKey: Buffer.from(safeStorage.encryptString(key)).toString("base64") });
    return { factcheck: await settingsView() };
  });
  ctx.loginSetting("fox:settings:factcheck:remove-key", async () => {
    const config = await loadConfig();
    delete config.encryptedKey;
    await saveConfig(config);
    return { factcheck: await settingsView() };
  });
  ctx.loginSetting("fox:settings:factcheck:model", async input => {
    const config = await loadConfig();
    await saveConfig({ ...config, model: validModel(String(input.model ?? "")) });
    return { factcheck: await settingsView() };
  });
}

export async function forgetFactCheckKey() {
  await rm(configFile(), { force: true });
}
