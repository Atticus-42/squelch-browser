// Update notices in the public edition (updates-ui.mjs hands over to this file there): a daily look at
// GitHub's latest release, one toast "Squelch <version> is available" with Download and Later, and
// the same answer in Settings > Updates. Nothing is downloaded or installed by Squelch itself.
// See ../release-check.mjs for the checking rules.
import { app, ipcMain, net } from "electron";
import { join } from "node:path";

import { ctx } from "../app-context.mjs";
import { CHECK_INTERVAL_MS, RELEASE_MODES, createJsonFileStore, createReleaseChecker, releaseModeOf } from "../release-check.mjs";

const FIRST_CHECK_MS = 2 * 60 * 1000;
// How often Squelch asks itself whether a check is due (the daily limit itself is the checker's job).
const TICK_MS = 60 * 60 * 1000;
// Only the engine's version is shown here. The private edition's engine-update advice assumes a source
// checkout, so the public edition shows the version and makes no request for it.
const engine = { chromium: process.versions.chrome, electron: process.versions.electron, patch: null, supported: true, checkedAt: null };

let checker = null;
let mode = "notify";

function publish(snapshot) {
  const contents = ctx.settingsWindow?.webContents;
  if (contents && !contents.isDestroyed() && snapshot) contents.send("fox:settings:updates", { ...snapshot, engine });
}

// The toast lives in the browser window's own UI; false (no window yet) lets the checker try again later.
function offer(release) {
  const contents = ctx.fox?.uiView?.webContents;
  if (!contents || contents.isDestroyed()) return false;
  contents.send("fox:update-offer", { version: release.version });
  return true;
}

export function updateSummary() {
  return { ready: false, status: checker?.snapshot().status ?? "unavailable" };
}

// There is no staged update to restart into: the person downloads and runs the installer.
export function restartToUpdate() {
  return false;
}

// Always the release page the checker found (or the project's releases list), never a page a window supplied.
function openReleasePage() {
  if (!checker || !ctx.tabManager) return false;
  ctx.tabManager.createTab(checker.releaseUrl());
  ctx.fox?.window?.focus?.();
  return true;
}

export async function startUpdates() {
  mode = releaseModeOf(await ctx.settingsStore.load());
  checker = createReleaseChecker({
    currentVersion: app.getVersion(),
    fetchImpl: (url, options) => net.fetch(url, options),
    getMode: () => mode,
    store: createJsonFileStore(join(app.getPath("userData"), "release-check.json")),
    onChange: publish,
    onAvailable: offer,
    intervalMs: CHECK_INTERVAL_MS
  });
  await checker.load();
  const scheduled = () => { void checker.checkIfDue(); };
  setTimeout(scheduled, Number(process.env.FOX_UPDATE_FIRST_CHECK_MS) || FIRST_CHECK_MS).unref?.();
  setInterval(scheduled, TICK_MS).unref?.();
}

export function registerUpdates() {
  const snapshot = () => (checker ? { ...checker.snapshot(), engine } : null);
  ctx.loginSetting("fox:settings:updates:get", () => ({ updates: snapshot() }));
  ctx.loginSetting("fox:settings:updates:mode", async input => {
    if (!RELEASE_MODES.includes(input.mode)) throw new Error("Unknown update setting.");
    const settings = await ctx.settingsStore.load();
    await ctx.settingsStore.save({ ...settings, updates: { ...(settings.updates ?? {}), mode: input.mode } });
    mode = input.mode;
    publish(checker?.snapshot());
    return { updates: snapshot() };
  });
  // "Check for updates" asks right away, whatever the setting: the person asked for it.
  ctx.loginSetting("fox:settings:updates:check", async () => {
    await checker?.check({ manual: true });
    return { updates: snapshot() };
  });
  ctx.loginSetting("fox:settings:updates:restart", () => ({ restarting: false }));
  ctx.loginSetting("fox:settings:updates:download", () => ({ opened: openReleasePage() }));
  // "Download" on the toast.
  ipcMain.handle("fox:update:open", event => ctx.fromUi(event) && openReleasePage());
}
