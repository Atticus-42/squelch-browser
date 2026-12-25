import { BrowserWindow, ipcMain, nativeTheme } from "electron";
import { join } from "node:path";
import { ctx } from "../app-context.mjs";
import { ACCENTS, appearanceOf, pageBackground } from "../appearance.mjs";
import { applyAccentTo, applyAppearance } from "./appearance-ui.mjs";
import { browserProfiles, importFromBrowser, importBookmarksHtml } from "./bookmarks-manager.mjs";
import { SEARCH_ENGINES, searchPrefs } from "../search-engines.mjs";
import { SHORTCUTS } from "../keyboard-shortcuts.mjs";
import { PRIVACY_PRESETS, welcomePatch } from "../welcome.mjs";

export let welcomeWindow = null;

async function welcomeState() {
  const settings = await ctx.settingsStore.load();
  const prefs = ctx.uiPrefs(settings);
  return {
    appearance: appearanceOf(settings),
    accents: Object.entries(ACCENTS).map(([id, { name }]) => ({ id, name })),
    engines: SEARCH_ENGINES.map(({ id, name }) => ({ id, name })),
    engine: searchPrefs(settings).engine.id,
    privacy: Object.entries(PRIVACY_PRESETS).find(([, values]) => Object.entries(values).every(([key, value]) => prefs[key] === value))?.[0] ?? null,
    shortcuts: SHORTCUTS,
    sources: (await browserProfiles()).filter(item => /^(chrome|edge):/u.test(item.key)).map(({ key, label }) => ({ key, label }))
  };
}

export function openWelcomeWindow() {
  if (!welcomeWindow || welcomeWindow.isDestroyed()) {
    welcomeWindow = new BrowserWindow({
      width: 920, height: 760, minWidth: 540, minHeight: 520, title: "Welcome to Squelch", icon: ctx.ICON_PATH,
      backgroundColor: pageBackground(nativeTheme.shouldUseDarkColors),
      webPreferences: { preload: join(ctx.here, "preload-ui.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    welcomeWindow.setMenuBarVisibility(false);
    welcomeWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    welcomeWindow.webContents.on("will-navigate", event => event.preventDefault());
    welcomeWindow.webContents.on("did-finish-load", () => { void applyAccentTo(welcomeWindow?.webContents); });
    welcomeWindow.on("closed", () => { welcomeWindow = null; });
    void welcomeWindow.loadFile(join(ctx.here, "ui", "welcome.html"));
  }
  welcomeWindow.show();
  welcomeWindow.focus();
  return true;
}

export function registerWelcome() {
  // Serialize clicks so a slow disk cannot reorder two choices.
  let queue = Promise.resolve();
  const handle = (name, action) => ipcMain.handle(`fox:welcome:${name}`, (event, input) => {
    if (event.sender !== welcomeWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return { ok: false, error: "Not permitted." };
    const result = queue.then(async () => {
      try { return { ok: true, ...await action(input) }; }
      catch (error) { return { ok: false, error: error.message }; }
    });
    queue = result.then(() => undefined);
    return result;
  });
  handle("state", welcomeState);
  handle("apply", async input => {
    // Each key the welcome choices touch is changed against its latest saved value; an invalid
    // choice throws in the first update, before anything is written.
    for (const key of ["appearance", "ui", "search"]) await ctx.settingsStore.update(key, saved => welcomePatch({ [key]: saved }, input)[key]);
    if (input.theme || input.accent) await applyAppearance();
    if (input.privacy) {
      await ctx.refreshBlockerSettings();
      await ctx.applyPrivacySettings();
    }
    await ctx.publishBrowserState();
    ctx.newTabUrl = await ctx.newTabPageUrl();
  });
  handle("import", async input => {
    if (input?.key === "firefox") return importBookmarksHtml(welcomeWindow);
    if (typeof input?.key !== "string" || !/^(chrome|edge):/u.test(input.key)) throw new Error("Choose a browser profile.");
    return importFromBrowser(input.key, { bookmarks: input.bookmarks !== false, history: input.history !== false, preferences: input.preferences !== false });
  });
  handle("finish", async () => {
    welcomeWindow?.close();
    ctx.fox.window.focus();
    ctx.fox.uiView.webContents.send("fox:focus-address");
  });
}
