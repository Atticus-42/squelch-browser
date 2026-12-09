import { ipcMain } from "electron";
import { ctx } from "../app-context.mjs";
import { boostSite, buildBoostCss, buildZapCss, cleanBoost, cleanBoosts, MAX_ZAPS, validZap } from "../boosts.mjs";
import { foldScript, SETTLE_FOLD_SCRIPT, STOP_ZAP_SCRIPT, ZAP_SCRIPT } from "../boosts-picker.mjs";

let saved = {};
let revision = "";
let writes = Promise.resolve();
const pickers = new Map();
const WORLD = 1013;

export function boostSheets(url) {
  const value = saved[boostSite(url)];
  return { look: buildBoostCss(value), zaps: buildZapCss(value) };
}

export function refreshBoosts(settings) {
  const next = cleanBoosts(settings.boosts);
  const key = JSON.stringify(next);
  saved = next;
  if (revision === key) return;
  revision = key;
  for (const win of ctx.browserWindows) {
    for (const { view } of win.tabManager.getTabViews()) {
      const contents = view.webContents;
      if (!contents.isDestroyed() && boostSite(contents.getURL())) contents.send("fox:boosts:apply", boostSheets(contents.getURL()));
    }
    if (!win.fox.uiView.webContents.isDestroyed()) win.fox.uiView.webContents.send("fox:boosts:changed");
  }
}

function active(win = ctx.currentWindow) {
  const contents = win?.tabManager.getActiveView()?.webContents;
  const site = contents && !contents.isDestroyed() ? boostSite(contents.getURL()) : "";
  return site ? { win, contents, site, tabId: win.tabManager.getState().activeTabId } : null;
}

function matches(target, input) {
  const now = active(target?.win);
  return target && now?.contents === target.contents && now.site === input?.site && now.tabId === input?.tabId;
}

function change(site, update) {
  const work = writes.then(async () => {
    const settings = await ctx.settingsStore.load();
    const boosts = cleanBoosts(settings.boosts);
    const next = update(cleanBoost(boosts[site]));
    if (next === null) delete boosts[site];
    else boosts[site] = cleanBoost(next);
    await ctx.settingsStore.save({ ...settings, boosts });
    refreshBoosts({ boosts });
    await ctx.publishBrowserState();
    return { ok: true, value: cleanBoost(boosts[site]), stored: Object.hasOwn(boosts, site) };
  });
  writes = work.catch(() => {});
  return work;
}

async function pick(target) {
  const { contents, site, win, tabId } = target;
  if (pickers.has(contents)) return;
  const token = {};
  pickers.set(contents, token);
  try {
    while (pickers.get(contents) === token && matches(target, { site, tabId })) {
      if (cleanBoost(saved[site]).zaps.length >= MAX_ZAPS) { ctx.toast("This site has 100 squelched elements. Undo one to add another."); break; }
      const selector = await contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: ZAP_SCRIPT }], true);
      if (!selector || !matches(target, { site, tabId }) || pickers.get(contents) !== token) break;
      if (validZap(selector)) await change(site, value => ({ ...value, zaps: [...value.zaps, selector] }));
    }
  } catch { /* Navigation or closing the tab ends the picker. */ }
  finally {
    if (pickers.get(contents) === token) {
      pickers.delete(contents);
      if (matches(target, { site, tabId }) && !win.fox.uiView.webContents.isDestroyed()) win.fox.uiView.webContents.send("fox:boosts:stopped", { site, tabId });
    }
  }
}

// Right-click "Squelch this": the same stored rule the picker makes (so it shows in, and is undone
// from, Customize this site), for the element under the pointer instead of one chosen in a loop.
export function canSquelch(contents) {
  return Boolean(contents && !contents.isDestroyed() && boostSite(contents.getURL()) && !pickers.has(contents));
}

export async function squelchAt(contents, x, y) {
  if (!canSquelch(contents)) return false;
  const site = boostSite(contents.getURL());
  const tabId = ctx.tabIdOfContents(contents);
  if (cleanBoost(saved[site]).zaps.length >= MAX_ZAPS) { ctx.toast("This site has 100 squelched elements. Undo one to add another."); return false; }
  // Menu coordinates are in view pixels; the page measures in CSS pixels, which a zoomed page scales.
  const zoom = contents.getZoomFactor?.() || 1;
  try {
    const selector = await contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: foldScript(x / zoom, y / zoom) }], true);
    if (!validZap(selector) || ctx.tabIdOfContents(contents) !== tabId || boostSite(contents.getURL()) !== site) return false;
    await change(site, value => ({ ...value, enabled: true, zaps: value.zaps.includes(selector) ? value.zaps : [...value.zaps, selector].slice(-MAX_ZAPS) }));
    ctx.toast(`Squelched on ${site}. Undo it in Customize this site.`);
    return true;
  } catch { return false; }
  finally { if (!contents.isDestroyed()) void contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: SETTLE_FOLD_SCRIPT }]).catch(() => {}); }
}

export function registerBoosts() {
  ipcMain.on("fox:boosts:config", event => {
    event.returnValue = event.senderFrame === event.sender.mainFrame && ctx.tabManager.getTabIdForWebContents(event.sender)
      ? boostSheets(event.senderFrame.url) : null;
  });
  ipcMain.handle("fox:boosts:get", event => {
    if (!ctx.fromUi(event)) return null;
    const target = active();
    return target ? { site: target.site, tabId: target.tabId, value: cleanBoost(saved[target.site]), stored: Object.hasOwn(saved, target.site) } : null;
  });
  ipcMain.handle("fox:boosts:edit", async (event, input) => {
    if (!ctx.fromUi(event)) return { ok: false };
    const target = active();
    if (!matches(target, input)) return { ok: false, error: "The page changed. Open Customize this site again." };
    if (input.action === "reset") return change(target.site, () => null);
    if (input.action === "clear") return change(target.site, value => ({ ...value, zaps: [] }));
    if (input.action === "undo" && typeof input.selector === "string") return change(target.site, value => ({ ...value, zaps: value.zaps.filter(item => item !== input.selector) }));
    if (input.action !== "look") return { ok: false };
    const patch = Object.fromEntries(["enabled", "font", "size", "colors", "css"].filter(key => Object.hasOwn(input.patch ?? {}, key)).map(key => [key, input.patch[key]]));
    return change(target.site, value => ({ ...value, ...patch }));
  });
  ipcMain.handle("fox:boosts:pick", async (event, input) => {
    if (!ctx.fromUi(event)) return { ok: false };
    const target = active();
    if (!matches(target, input)) return { ok: false };
    await change(target.site, value => ({ ...value, enabled: true }));
    if (!matches(target, input)) return { ok: false };
    target.contents.focus();
    void pick(target);
    return { ok: true };
  });
  ipcMain.handle("fox:boosts:stop", event => {
    if (!ctx.fromUi(event)) return false;
    for (const [contents] of pickers) {
      if (!ctx.currentWindow.tabManager.getTabIdForWebContents(contents)) continue;
      pickers.delete(contents);
      if (!contents.isDestroyed()) void contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: STOP_ZAP_SCRIPT }]).catch(() => {});
    }
    return true;
  });
  ipcMain.handle("fox:settings:boosts-remove", async (event, site) => {
    if (event.sender !== ctx.settingsWindow?.webContents || !Object.hasOwn(saved, site)) return { ok: false };
    return change(site, () => null);
  });
}
