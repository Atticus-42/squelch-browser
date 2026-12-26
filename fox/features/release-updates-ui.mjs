// Updates in the public edition (updates-ui.mjs hands over to this file there): a daily look at
// GitHub's latest release, and then, by the Updates setting:
//   auto    an installed Squelch downloads the release, checks its signature and checksum, shows
//           "Squelch <version> is ready" with a dot on the menu button, and installs it when Squelch
//           closes (or at once with Restart to update). The ZIP edition and runs from source can't
//           install by themselves and behave like "notify".
//   notify  one toast "Squelch <version> is available" with Download and Later; nothing is fetched.
//   off     no check at all, except "Check for updates" in Settings.
// The rules are in ../release-check.mjs (the check) and ../release-update.mjs (download, signature,
// install); this file only connects them to Electron.
import { BaseWindow, app, ipcMain, net } from "electron";
import { join } from "node:path";

import { ctx } from "../app-context.mjs";
import { RELEASE_MODES, createJsonFileStore, releaseModeOf } from "../release-check.mjs";
import { createReleaseFetch } from "../release-fetch.mjs";
import { autoInstallSupported, createQuitPlan, createReleaseUpdates, testOverrides } from "../release-update.mjs";
import { UPDATE_PUBLIC_KEY } from "../update-key.mjs";

const FIRST_CHECK_MS = 2 * 60 * 1000;
// How often Squelch asks itself whether anything is due (the daily limit itself is the checker's job).
const TICK_MS = 60 * 60 * 1000;
// Only the engine's version is shown here. The private edition's engine-update advice assumes a source
// checkout, so the public edition shows the version and makes no request for it.
const engine = { chromium: process.versions.chrome, electron: process.versions.electron, patch: null, supported: true, checkedAt: null };

let updates = null;
let mode = "auto";
// Whether the installer starts at will-quit, and whether Squelch comes back after it.
const quitPlan = createQuitPlan();
let installerStarted = false;

// Windows tells every top-level window when it is shutting down or logging off (Windows only;
// powerMonitor's "shutdown" is for Linux and macOS, which have no installer anyway). Browser windows
// are BaseWindows, which have no "created" event, so every window is looked at whenever the update
// state changes and on each tick; one watched window is enough to hear it.
const watchedWindows = new WeakSet();
function watchSessionEnd() {
  for (const window of BaseWindow.getAllWindows()) {
    if (watchedWindows.has(window)) continue;
    watchedWindows.add(window);
    window.on("query-session-end", () => quitPlan.sessionEnding());
    window.on("session-end", () => quitPlan.sessionEnding());
  }
}

function publish(snapshot) {
  watchSessionEnd();
  const contents = ctx.settingsWindow?.webContents;
  if (contents && !contents.isDestroyed() && snapshot) contents.send("fox:settings:updates", { ...snapshot, engine });
  // The dot on the menu button and "Restart to update" follow the same state.
  void ctx.publishBrowserState?.();
}

// The toasts live in the browser window's own UI; false (no window yet) means "try again later".
function toast(message) {
  const contents = ctx.fox?.uiView?.webContents;
  if (!contents || contents.isDestroyed()) return false;
  contents.send("fox:update-offer", message);
  return true;
}

export function updateSummary() {
  const snapshot = updates?.snapshot();
  return snapshot ? { ready: snapshot.ready, status: snapshot.status } : { ready: false, status: "unavailable" };
}

// Quits Squelch; the staged installer then runs and starts Squelch again (see will-quit below).
// The staged file is checked first, so a restart is never offered into nothing.
export function restartToUpdate() {
  if (!updates?.stagedIntact()) return false;
  // Forgotten again if the quit is cancelled (see createQuitPlan).
  quitPlan.restartRequested();
  app.quit();
  return true;
}

// Always the release page the checker found (or the project's releases list), never a page a window supplied.
function openReleasePage() {
  if (!updates || !ctx.tabManager) return false;
  ctx.tabManager.createTab(updates.releaseUrl());
  ctx.fox?.window?.focus?.();
  return true;
}

export async function startUpdates() {
  mode = releaseModeOf(await ctx.settingsStore.load());
  updates = createReleaseUpdates({
    currentVersion: app.getVersion(),
    // Not net.fetch: it hides where an answer came from (see release-fetch.mjs).
    fetchImpl: createReleaseFetch(options => net.request(options)),
    getMode: () => mode,
    // Only a Squelch set up by the installer can run the installer over itself.
    supported: autoInstallSupported({ packaged: app.isPackaged, execPath: process.execPath }),
    store: createJsonFileStore(join(app.getPath("userData"), "release-check.json")),
    dir: join(app.getPath("userData"), "updates"),
    publicKey: UPDATE_PUBLIC_KEY,
    onChange: publish,
    onAvailable: release => toast({ version: release.version }),
    onReady: ({ version }) => toast({ version, ready: true }),
    // Nothing unless the end-to-end environment is set: see testOverrides().
    ...testOverrides()
  });
  await updates.load();
  const scheduled = () => { watchSessionEnd(); void updates.tick(); };
  setTimeout(scheduled, Number(process.env.FOX_UPDATE_FIRST_CHECK_MS) || FIRST_CHECK_MS).unref?.();
  setInterval(scheduled, TICK_MS).unref?.();
  // Like Chrome: a ready update installs once Squelch has closed, without asking again. The staged
  // file's signature and checksum are checked once more just before it is started.
  app.on("will-quit", () => {
    // Sync may hold the quit for a last upload; Squelch quits again afterwards.
    if (installerStarted || ctx.quitHeld?.()) return;
    const { install, relaunch } = quitPlan.atQuit();
    // Windows is shutting down or logging off: the installer would be killed halfway. The staged
    // update stays and installs at the next close instead.
    if (!install) return;
    installerStarted = updates.install({ relaunch });
  });
  watchSessionEnd();
  app.on("browser-window-created", watchSessionEnd);
}

export function registerUpdates() {
  const snapshot = () => (updates ? { ...updates.snapshot(), engine } : null);
  ctx.loginSetting("fox:settings:updates:get", () => ({ updates: snapshot() }));
  ctx.loginSetting("fox:settings:updates:mode", async input => {
    if (!RELEASE_MODES.includes(input.mode)) throw new Error("Unknown update setting.");
    await ctx.settingsStore.update("updates", saved => ({ ...(saved ?? {}), mode: input.mode }));
    mode = input.mode;
    // Leaving "auto" drops a staged installer; choosing it fetches a release already known about.
    updates?.modeChanged();
    return { updates: snapshot() };
  });
  // "Check for updates" asks right away, whatever the setting: the person asked for it.
  ctx.loginSetting("fox:settings:updates:check", async () => {
    await updates?.check();
    return { updates: snapshot() };
  });
  ctx.loginSetting("fox:settings:updates:restart", () => ({ restarting: restartToUpdate() }));
  ctx.loginSetting("fox:settings:updates:download", () => ({ opened: openReleasePage() }));
  // "Download" on the toast.
  ipcMain.handle("fox:update:open", event => ctx.fromUi(event) && openReleasePage());
}
