// Page translation on this PC (Bergamot and Firefox's models): detects a page's language,
// offers to translate it, and runs translations requested by the page-side helper.
import { detectLanguage, languageName, normalizeLanguage } from "../translation.mjs";
import { originOfUrl, siteOfOrigin } from "./passwords.mjs";
import { app, ipcMain, session } from "electron";
import { randomUUID } from "node:crypto";

import { ctx } from "../app-context.mjs";

export const pageLanguages = new Map();

export const translationStates = new Map();

export const translationTokens = new Map();

const stickyTranslations = new Map();

const packDownloads = new Map();

/* Page translation (on this PC, with Firefox's models) */
const listOf = value => (Array.isArray(value) ? value.filter(item => typeof item === "string").slice(0, 200) : []);

export function translationPrefs(settings) {
  const saved = settings?.translation ?? {};
  return {
    target: normalizeLanguage(saved.target) || normalizeLanguage(app.getLocale()) || "en",
    offer: saved.offer !== false,
    never: listOf(saved.never), neverSites: listOf(saved.neverSites), always: listOf(saved.always)
  };
}

async function saveTranslationPrefs(change) {
  const settings = await ctx.settingsStore.load();
  const prefs = change(translationPrefs(settings));
  await ctx.settingsStore.save({ ...settings, translation: prefs });
  return prefs;
}

const sameLanguage = (a, b) => a === b || (a.split("-")[0] === b.split("-")[0] && !a.startsWith("zh"));

export const contentsOfTab = tabId => ctx.tabManager.getTabViews().find(item => item.id === tabId)?.view.webContents ?? null;

let translationPublishTimer = null;

function publishTranslationSoon() {
  if (translationPublishTimer) return;
  translationPublishTimer = setTimeout(() => {
    translationPublishTimer = null;
    void ctx.publishBrowserState();
  }, 250);
}

export function noteDownload({ hash, received }) {
  packDownloads.set(hash, received);
  for (const state of translationStates.values()) {
    if (state.state === "downloading") state.received = [...packDownloads.values()].reduce((sum, value) => sum + value, 0);
  }
  publishTranslationSoon();
}

async function onPageLanguage(source, info) {
  const lang = detectLanguage({ declared: String(info?.declared ?? ""), sample: String(info?.sample ?? "").slice(0, 5000) });
  pageLanguages.set(source.id, { lang, origin: source.origin });
  translationStates.delete(source.tabId);
  const prefs = translationPrefs(await ctx.settingsStore.load());
  if (!lang || sameLanguage(lang, prefs.target) || !(await ctx.translationService.supports(lang, prefs.target).catch(() => false))) {
    return publishTranslationSoon();
  }
  const site = siteOfOrigin(source.origin);
  const sticky = stickyTranslations.get(source.tabId);
  // Like Chrome: keep translating as you move around a site you translated, or a language you always translate.
  if (prefs.always.includes(lang) || (sticky?.site === site && sticky.from === lang)) {
    return startTranslation(source.tabId, lang, sticky?.site === site ? sticky.to : prefs.target);
  }
  const quiet = !prefs.offer || prefs.never.includes(lang) || prefs.neverSites.includes(site);
  translationStates.set(source.tabId, { state: quiet ? "available" : "offer", from: lang, to: prefs.target });
  publishTranslationSoon();
}

async function startTranslation(tabId, from, to) {
  const contents = contentsOfTab(tabId);
  if (!contents || !from || !to || sameLanguage(from, to)) return false;
  if (!(await ctx.translationService.supports(from, to).catch(() => false))) {
    ctx.toast(`Squelch can't translate ${languageName(from)} to ${languageName(to)} yet`);
    return false;
  }
  const token = randomUUID();
  translationTokens.set(contents.id, { token, from, to });
  const pending = await ctx.translationService.pendingBytes(from, to).catch(() => 0);
  packDownloads.clear();
  translationStates.set(tabId, { state: pending ? "downloading" : "translating", from, to, pending, received: 0, done: 0, total: 0 });
  contents.send("fox:translate:start", { token });
  publishTranslationSoon();
  return true;
}

function showOriginal(tabId) {
  const contents = contentsOfTab(tabId);
  const state = translationStates.get(tabId);
  if (contents) {
    contents.send("fox:translate:stop");
    translationTokens.delete(contents.id);
  }
  stickyTranslations.delete(tabId);
  if (state) translationStates.set(tabId, { state: "available", from: state.from, to: state.to });
  publishTranslationSoon();
}

export async function translationAction(tabId, action, to) {
  const state = translationStates.get(tabId);
  const contents = contentsOfTab(tabId);
  const page = contents ? pageLanguages.get(contents.id) : null;
  const from = state?.from ?? page?.lang;
  const tab = ctx.tabManager.getState().tabs.find(item => item.id === tabId);
  const site = siteOfOrigin(originOfUrl(tab?.url));
  if (action === "translate") {
    const prefs = translationPrefs(await ctx.settingsStore.load());
    const target = normalizeLanguage(to) || state?.to || prefs.target;
    if (!from) {
      ctx.toast("Squelch couldn't tell what language this page is in");
      return false;
    }
    return startTranslation(tabId, from, target);
  }
  if (action === "original") {
    showOriginal(tabId);
    return true;
  }
  if (action === "dismiss") {
    if (state) translationStates.set(tabId, { state: "available", from: state.from, to: state.to });
  } else if (action === "never-lang" && from) {
    await saveTranslationPrefs(prefs => ({ ...prefs, never: [...new Set([...prefs.never, from])], always: prefs.always.filter(item => item !== from) }));
    if (state) translationStates.set(tabId, { state: "available", from: state.from, to: state.to });
  } else if (action === "never-site" && site) {
    await saveTranslationPrefs(prefs => ({ ...prefs, neverSites: [...new Set([...prefs.neverSites, site])] }));
    if (state) translationStates.set(tabId, { state: "available", from: state.from, to: state.to });
  } else if (action === "always-lang" && from) {
    const prefs = await saveTranslationPrefs(current => ({
      ...current, always: current.always.includes(from) ? current.always.filter(item => item !== from) : [...current.always, from],
      never: current.never.filter(item => item !== from)
    }));
    ctx.toast(prefs.always.includes(from) ? `Squelch will always translate ${languageName(from)}` : `Squelch will ask before translating ${languageName(from)}`);
  }
  publishTranslationSoon();
  return true;
}

export async function translateSelection(contents, text) {
  const clean = String(text ?? "").trim().slice(0, 5000);
  if (!clean || !ctx.fox) return;
  const prefs = translationPrefs(await ctx.settingsStore.load());
  const page = pageLanguages.get(contents.id);
  const from = detectLanguage({ sample: clean }) || page?.lang || "";
  const send = message => ctx.fox.uiView.webContents.send("fox:translate:selection", { text: clean.slice(0, 300), to: prefs.target, toName: languageName(prefs.target), ...message });
  if (!from) return send({ state: "error", error: "Squelch couldn't tell what language that is." });
  if (sameLanguage(from, prefs.target)) return send({ state: "error", error: `That's already in ${languageName(prefs.target)}.` });
  send({ state: "working", from, fromName: languageName(from) });
  try {
    const [result] = await ctx.translationService.translate(from, prefs.target, [{ text: clean }]);
    send({ state: "done", from, fromName: languageName(from), result });
  } catch (error) {
    send({ state: "error", from, fromName: languageName(from), error: error.message });
  }
}

export function translationView(tabId, settings) {
  const state = translationStates.get(tabId);
  if (!state) return null;
  return { ...state, fromName: languageName(state.from), toName: languageName(state.to), always: translationPrefs(settings).always.includes(state.from) };
}

export function registerTranslation() {
  ipcMain.on("fox:translate:page", (event, info) => {
    const source = ctx.loginSource(event);
    if (source && ctx.translationService) void onPageLanguage(source, info).catch(() => {});
  });
  ipcMain.handle("fox:translate:batch", async (event, { token, items } = {}) => {
    const source = ctx.loginSource(event);
    const session = source ? translationTokens.get(source.id) : null;
    if (!session || session.token !== token || !Array.isArray(items)) return null;
    const clean = items.slice(0, 100).map(item => (typeof item?.html === "string"
      ? { html: item.html.slice(0, 20_000) } : { text: String(item?.text ?? "").slice(0, 5000) }));
    try {
      const out = await ctx.translationService.translate(session.from, session.to, clean);
      const state = translationStates.get(source.tabId);
      if (state?.state === "downloading") {
        state.state = "translating";
        publishTranslationSoon();
      }
      return out;
    } catch (error) {
      const state = translationStates.get(source.tabId);
      translationStates.set(source.tabId, { ...(state ?? { from: session.from, to: session.to }), state: "error", error: error.message });
      translationTokens.delete(source.id);
      publishTranslationSoon();
      return null;
    }
  });
  ipcMain.on("fox:translate:progress", (event, { done, total, finished, token } = {}) => {
    const source = ctx.loginSource(event);
    const session = source ? translationTokens.get(source.id) : null;
    const state = source ? translationStates.get(source.tabId) : null;
    if (!session || session.token !== token || !state || state.state === "error") return;
    Object.assign(state, { done: Number(done) || 0, total: Number(total) || 0 });
    if (finished) {
      state.state = "done";
      stickyTranslations.set(source.tabId, { site: siteOfOrigin(source.origin), from: session.from, to: session.to });
    } else state.state = "translating";
    publishTranslationSoon();
  });
  ipcMain.handle("fox:translate:action", (event, { tabId, action, to } = {}) =>
    ctx.fromUi(event) && typeof tabId === "string" && ["translate", "original", "dismiss", "never-lang", "never-site", "always-lang"].includes(action)
      ? translationAction(tabId, action, typeof to === "string" ? to : undefined) : false);
  ipcMain.handle("fox:translate:languages", async event => {
    if (!ctx.fromUi(event) && event.sender !== ctx.settingsWindow?.webContents) return [];
    const { targets } = await ctx.translationService.languages().catch(() => ({ targets: new Set() }));
    return [...targets].map(code => ({ code, name: languageName(code) })).sort((a, b) => a.name.localeCompare(b.name));
  });
  ctx.loginSetting("fox:settings:translation", async changes => {
    await saveTranslationPrefs(prefs => ({
      ...prefs,
      ...(normalizeLanguage(changes.target) ? { target: normalizeLanguage(changes.target) } : {}),
      ...(typeof changes.offer === "boolean" ? { offer: changes.offer } : {}),
      ...(Array.isArray(changes.never) ? { never: listOf(changes.never) } : {}),
      ...(Array.isArray(changes.neverSites) ? { neverSites: listOf(changes.neverSites) } : {}),
      ...(Array.isArray(changes.always) ? { always: listOf(changes.always) } : {})
    }));
    await ctx.publishBrowserState();
  });
  ctx.loginSetting("fox:settings:remove-translation-packs", async () => {
    await ctx.translationService.removePacks();
    await ctx.publishBrowserState();
  });
}
