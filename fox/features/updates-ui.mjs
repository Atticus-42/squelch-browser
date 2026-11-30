// Automatic updates: background checks and builds, a quiet "update ready" dot on the menu button,
// "Restart to update" in the menu, and installing on close. See ../updater.mjs.
import { CHECK_EVERY_MS, FIRST_CHECK_MS, UPDATE_MODES, createUpdater, readBuildInfo, startInstaller, updateModeOf } from "../updater.mjs";
import { availableElectronVersions, electronAdvice } from "../electron-updates.mjs";
import { app, net } from "electron";
import { join } from "node:path";

import { ctx } from "../app-context.mjs";

let updater = null;
let mode = "auto";
let relaunchAfterQuit = false;
let installerStarted = false;
// The web engine (Chromium inside Electron): is a security patch out for the version Squelch runs?
let engine = { chromium: process.versions.chrome, electron: process.versions.electron, patch: null, supported: true, checkedAt: null };
const ENGINE_CHECK_MS = 3 * 24 * 60 * 60 * 1000;

async function checkEngine() {
  try {
    const drm = /\+wvcus$/u.test(process.versions.electron) || typeof (await import("electron")).components?.whenReady === "function";
    const advice = electronAdvice(process.versions.electron.replace(/\+wvcus$/u, ""), await availableElectronVersions({ drm, fetchImpl: (url, options) => net.fetch(url, options) }));
    engine = { ...engine, patch: advice.patch, supported: advice.supported, newestMajor: advice.newestMajor, drm, checkedAt: Date.now() };
    publish(updater?.snapshot());
  } catch {
    // Offline: check again later.
  }
}

function publish(snapshot) {
  const contents = ctx.settingsWindow?.webContents;
  if (contents && !contents.isDestroyed() && snapshot) contents.send("fox:settings:updates", { ...snapshot, engine });
  void ctx.publishBrowserState?.();
}

export function updateSummary() {
  const snapshot = updater?.snapshot();
  return snapshot ? { ready: snapshot.ready, status: snapshot.status } : { ready: false, status: "unavailable" };
}

export function restartToUpdate() {
  if (!updater?.readyOutput()) return false;
  relaunchAfterQuit = true;
  app.quit();
  return true;
}

// Only an installed build has build-info.json; running from source (npm run fox) never updates itself.
async function buildInfo() {
  if (process.env.FOX_UPDATE_BUILD_INFO) return readBuildInfo(process.env.FOX_UPDATE_BUILD_INFO);
  if (!app.isPackaged) return null;
  return readBuildInfo(join(ctx.here, "build-info.json"));
}

export async function startUpdates() {
  mode = updateModeOf(await ctx.settingsStore.load());
  updater = createUpdater({
    build: await buildInfo(),
    dataDir: app.getPath("userData"),
    nodePath: process.execPath,
    getMode: () => mode,
    onChange: publish
  });
  await updater.load();
  const scheduled = () => {
    if (mode !== "off" && !updater.isBusy()) void updater.check();
  };
  setTimeout(scheduled, Number(process.env.FOX_UPDATE_FIRST_CHECK_MS) || FIRST_CHECK_MS).unref?.();
  setInterval(scheduled, CHECK_EVERY_MS).unref?.();
  setTimeout(() => { void checkEngine(); }, Number(process.env.FOX_UPDATE_FIRST_CHECK_MS) || FIRST_CHECK_MS).unref?.();
  setInterval(() => { void checkEngine(); }, ENGINE_CHECK_MS).unref?.();
  // Like Chrome: a ready update installs once Squelch has closed, without asking again.
  app.on("will-quit", () => {
    const output = updater.readyOutput();
    // Sync may hold the quit for a last upload; Squelch quits again afterwards.
    if (!output || updater.isBusy() || installerStarted || ctx.quitHeld?.()) return;
    installerStarted = true;
    if (relaunchAfterQuit || mode === "auto") startInstaller(output, { relaunch: relaunchAfterQuit });
  });
}

export function registerUpdates() {
  ctx.loginSetting("fox:settings:updates:get", () => ({ updates: updater ? { ...updater.snapshot(), engine } : null }));
  ctx.loginSetting("fox:settings:updates:mode", async input => {
    if (!UPDATE_MODES.includes(input.mode)) throw new Error("Unknown update mode.");
    const settings = await ctx.settingsStore.load();
    await ctx.settingsStore.save({ ...settings, updates: { ...(settings.updates ?? {}), mode: input.mode } });
    mode = input.mode;
    publish(updater?.snapshot());
    return { updates: updater?.snapshot() ?? null };
  });
  // "Check now" also builds the update, whatever the mode: the person asked for it.
  ctx.loginSetting("fox:settings:updates:check", async () => {
    await checkEngine();
    const snapshot = await updater?.check({ prepare: true });
    return { updates: snapshot ? { ...snapshot, engine } : null };
  });
  ctx.loginSetting("fox:settings:updates:restart", () => ({ restarting: restartToUpdate() }));
}
