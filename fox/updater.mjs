// Automatic updates for an installed Squelch that was built from a git checkout (npm run install:fox).
// Like Chrome and Edge, and unlike Firefox's "restart to keep browsing": Squelch checks and builds the
// update quietly in the background, never interrupts, and installs it when you close Squelch (or right
// away with "Restart to update"). Builds come from the checkout's origin/master in a separate
// folder, so your own working copy is never touched.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const UPDATE_MODES = Object.freeze(["auto", "ask", "off"]);
export const DEFAULT_UPDATE_MODE = "auto";
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
export const FIRST_CHECK_MS = 2 * 60 * 1000;
const BRANCH = "master";
const MAX_NOTES = 30;
// Only these folders end up in the app, so other commits don't count as updates.
const APP_PATHS = ["fox", "package.json", "scripts/installer", "scripts/package-fox.mjs", "scripts/fox-package-config.mjs"];

export const updateModeOf = settings => (UPDATE_MODES.includes(settings?.updates?.mode) ? settings.updates.mode : DEFAULT_UPDATE_MODE);

export function appPaths(prefix = "") {
  const base = String(prefix ?? "").replace(/[\\/]+$/u, "");
  return APP_PATHS.map(path => (base ? `${base}/${path}` : path));
}

export function validBuildInfo(info) {
  return Boolean(info && /^[0-9a-f]{40}$/u.test(info.commit ?? "") && typeof info.repo === "string" && info.repo && typeof (info.prefix ?? "") === "string");
}

export async function readBuildInfo(file) {
  try {
    const info = JSON.parse(await readFile(file, "utf8"));
    return validBuildInfo(info) ? { prefix: "", ...info } : null;
  } catch {
    return null;
  }
}

// "abc1234\tSubject" lines from git log, newest first.
export function parseNotes(text) {
  return String(text ?? "").split(/\r?\n/u).map(line => line.trim()).filter(Boolean).slice(0, MAX_NOTES).map(line => {
    const [commit, ...rest] = line.split("\t");
    return { commit, subject: rest.join("\t").trim() };
  }).filter(note => note.commit && note.subject);
}

export function runCommand(command, args, { cwd, env, timeout = 10 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, env: env ? { ...process.env, ...env } : process.env, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        error.message = `${error.message}\n${String(stderr ?? "").slice(-2000)}`;
        reject(error);
      } else resolve(String(stdout ?? ""));
    });
  });
}

// Looks for newer app commits on origin/master than the one this Squelch was built from.
export async function checkForUpdate({ build, run = runCommand }) {
  const git = (...args) => run("git", ["-C", build.repo, ...args]);
  await git("fetch", "--quiet", "origin", BRANCH);
  const latest = (await git("rev-parse", `origin/${BRANCH}`)).trim();
  if (!latest || latest === build.commit) return { available: false, latest, notes: [] };
  // Only ever move forward: a build that's ahead of (or off) master isn't replaced.
  try {
    await git("merge-base", "--is-ancestor", build.commit, latest);
  } catch {
    return { available: false, latest, notes: [], reason: "This Squelch was built from commits that aren't on master." };
  }
  const notes = parseNotes(await git("log", "--no-merges", "--format=%h%x09%s", `${build.commit}..${latest}`, "--", ...appPaths(build.prefix)));
  return { available: notes.length > 0, latest, notes };
}

// Windows' own tar (bsdtar); a GNU tar from Git for Windows would read "C:" as a remote host.
export const tarPath = (platform = process.platform, env = process.env) =>
  (platform === "win32" ? join(env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar");

// Builds the update into workDir from a clean copy of origin/master (git archive), reusing the
// checkout's node_modules through a junction. Returns the folder with the new Squelch and its installer.
export async function prepareUpdate({ build, latest, workDir, nodePath, run = runCommand }) {
  const source = join(workDir, "source");
  const archive = join(workDir, "source.tar");
  await rm(workDir, { recursive: true, force: true });
  await mkdir(source, { recursive: true });
  await run("git", ["-C", build.repo, "archive", "--format=tar", "-o", archive, latest, ...(build.prefix ? [build.prefix] : [])]);
  await run(tarPath(), ["-xf", archive, "-C", source]);
  await rm(archive, { force: true });
  const project = build.prefix ? join(source, ...build.prefix.split("/")) : source;
  const modules = join(build.repo, ...(build.prefix ? build.prefix.split("/") : []), "node_modules");
  if (!existsSync(modules)) throw new Error("Squelch's source folder has no node_modules (run npm install there).");
  await symlink(modules, join(project, "node_modules"), "junction");
  await run(nodePath, [join(project, "scripts", "package-fox.mjs")], {
    cwd: project,
    env: { ELECTRON_RUN_AS_NODE: "1", ELECTRON_NO_ASAR: "1", FOX_BUILD_COMMIT: latest, FOX_BUILD_REPO: build.repo, FOX_BUILD_PREFIX: build.prefix ?? "", FOX_DRM: build.drm ? "1" : "" }
  });
  const output = join(project, "dist", "Squelch Browser-win32-x64");
  if (!existsSync(join(output, "Squelch Browser.exe")) || !existsSync(join(output, "Install-Fox.ps1"))) throw new Error("The update build didn't produce Squelch Browser.");
  return output;
}

// Runs the packaged installer after Squelch exits; it replaces the program files (and reopens Squelch).
export function installCommand(output, { relaunch }) {
  return {
    command: "powershell.exe",
    args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", join(output, "Install-Fox.ps1"), ...(relaunch ? [] : ["-NoLaunch"])]
  };
}

export function startInstaller(output, { relaunch, spawnImpl = spawn }) {
  const { command, args } = installCommand(output, { relaunch });
  const child = spawnImpl(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref?.();
  return child;
}

/* Keeps the update state (checking, building, ready) and a record of a ready update on disk. */
export function createUpdater({ build, dataDir, nodePath, getMode, now = Date.now, run = runCommand, onChange = () => {} }) {
  const workDir = join(dataDir, "update");
  const readyFile = join(dataDir, "update-ready.json");
  let state = { status: build ? "idle" : "unavailable", checkedAt: null, notes: [], error: "", latest: null };
  let ready = null;
  let busy = null;

  const set = changes => {
    state = { ...state, ...changes };
    onChange(snapshot());
  };
  const snapshot = () => ({
    ...state,
    available: Boolean(build),
    current: build ? { commit: build.commit.slice(0, 7), builtAt: build.builtAt ?? null } : null,
    ready: Boolean(ready),
    mode: getMode()
  });

  // A ready update counts only while it is newer than the running build; one built earlier (for
  // example before Squelch was installed some other way) would otherwise be offered forever, and
  // installing it on close would go back to an older version.
  const isNewer = async commit => {
    if (!commit || commit === build.commit) return false;
    try {
      await run("git", ["-C", build.repo, "merge-base", "--is-ancestor", build.commit, commit]);
      return true;
    } catch {
      return false;
    }
  };
  const discardReady = async () => {
    ready = null;
    await rm(readyFile, { force: true });
    await rm(workDir, { recursive: true, force: true });
  };

  async function load() {
    if (!build) return snapshot();
    try {
      const saved = JSON.parse(await readFile(readyFile, "utf8"));
      if (saved.commit === build.commit || !(await isNewer(saved.commit))) {
        // Already installed, or older than what is installed: tidy up the build folder.
        await discardReady();
      } else if (saved.output && existsSync(join(saved.output, "Install-Fox.ps1"))) {
        ready = saved;
        state = { ...state, status: "ready", notes: saved.notes ?? [], latest: saved.commit };
      }
    } catch {
      // No update waiting.
    }
    return snapshot();
  }

  // prepare: build the update right away (automatic mode, or the person asked for it).
  async function check({ prepare = getMode() === "auto" } = {}) {
    if (!build) return snapshot();
    if (busy) return busy;
    busy = (async () => {
      try {
        set({ status: "checking", error: "" });
        const found = await checkForUpdate({ build, run });
        if (!found.available) {
          // Nothing newer on master: a ready update left over can only be the same or older.
          if (ready) await discardReady();
          set({ status: "current", checkedAt: now(), notes: [], latest: found.latest, reason: found.reason ?? "" });
          return snapshot();
        }
        if (ready?.commit === found.latest) {
          set({ status: "ready", checkedAt: now() });
          return snapshot();
        }
        if (!prepare) {
          set({ status: "found", checkedAt: now(), notes: found.notes, latest: found.latest });
          return snapshot();
        }
        set({ status: "building", checkedAt: now(), notes: found.notes, latest: found.latest });
        const output = await prepareUpdate({ build, latest: found.latest, workDir, nodePath, run });
        ready = { commit: found.latest, output, notes: found.notes, preparedAt: now() };
        await writeFile(readyFile, JSON.stringify(ready));
        set({ status: "ready" });
      } catch (error) {
        set({ status: "error", error: String(error?.message ?? error).split("\n")[0].slice(0, 300), checkedAt: now() });
      } finally {
        busy = null;
      }
      return snapshot();
    })();
    return busy;
  }

  return {
    load,
    check,
    snapshot,
    readyOutput: () => ready?.output ?? null,
    isBusy: () => Boolean(busy)
  };
}
