import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { appPaths, checkForUpdate, createUpdater, installCommand, parseNotes, readBuildInfo, tarPath, updateModeOf, validBuildInfo } from "../updater.mjs";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const build = { commit: OLD, repo: "C:/src/hel", prefix: "outputs/app", builtAt: "2026-09-01T00:00:00Z" };

// A fake git: answers by subcommand and records every call.
function fakeGit({ latest = NEW, ancestor = true, log = `${NEW.slice(0, 7)}\tfeat: faster tabs\n1234567\tfix: downloads\n` } = {}) {
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, ...args]);
    const sub = args[2];
    if (sub === "fetch") return "";
    if (sub === "rev-parse") return `${latest}\n`;
    if (sub === "merge-base") {
      if (!ancestor) throw new Error("not an ancestor");
      return "";
    }
    if (sub === "log") return log;
    throw new Error(`unexpected ${args.join(" ")}`);
  };
  return { run, calls };
}

test("reads the update mode, defaulting to automatic", () => {
  assert.equal(updateModeOf({}), "auto");
  assert.equal(updateModeOf({ updates: { mode: "ask" } }), "ask");
  assert.equal(updateModeOf({ updates: { mode: "sometimes" } }), "auto");
});

test("only app folders count as updates", () => {
assert.deepEqual(appPaths("outputs/app/").slice(0, 3), ["outputs/app/fox", "outputs/app/package.json", "outputs/app/scripts/installer"]);
assert.ok(!appPaths("").some(path => path.includes("test")));
});

test("validates build info and survives a missing or broken file", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-updater-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(await readBuildInfo(join(dir, "missing.json")), null);
  await writeFile(join(dir, "bad.json"), "{");
  assert.equal(await readBuildInfo(join(dir, "bad.json")), null);
  await writeFile(join(dir, "short.json"), JSON.stringify({ commit: "abc", repo: "x" }));
  assert.equal(await readBuildInfo(join(dir, "short.json")), null);
  await writeFile(join(dir, "ok.json"), JSON.stringify({ commit: OLD, repo: "C:/src" }));
  assert.deepEqual(await readBuildInfo(join(dir, "ok.json")), { prefix: "", commit: OLD, repo: "C:/src" });
  assert.equal(validBuildInfo(build), true);
});

test("parses git log lines into notes", () => {
  assert.deepEqual(parseNotes("abc1234\tfeat: one\r\n\nbad line\ndef5678\tfix: two\tthree\n"), [
    { commit: "abc1234", subject: "feat: one" },
    { commit: "def5678", subject: "fix: two\tthree" }
  ]);
});

test("finds newer app commits on origin/master", async () => {
  const git = fakeGit();
  const found = await checkForUpdate({ build, run: git.run });
  assert.equal(found.available, true);
  assert.equal(found.latest, NEW);
  assert.deepEqual(found.notes.map(note => note.subject), ["feat: faster tabs", "fix: downloads"]);
  const log = git.calls.find(call => call[3] === "log");
  assert.ok(log.includes(`${OLD}..${NEW}`) && log.includes("outputs/app/fox"), log.join(" "));
  assert.ok(git.calls.every(call => call[0] === "git" && call[1] === "-C" && call[2] === build.repo));
});

test("no update when nothing changed, when only other folders changed, or when the build isn't on master", async () => {
  assert.equal((await checkForUpdate({ build, run: fakeGit({ latest: OLD }).run })).available, false);
  assert.equal((await checkForUpdate({ build, run: fakeGit({ log: "" }).run })).available, false);
  const diverged = await checkForUpdate({ build, run: fakeGit({ ancestor: false }).run });
  assert.equal(diverged.available, false);
  assert.match(diverged.reason, /aren't on master/u);
});

test("uses Windows' own tar, which understands C:\\ paths", () => {
  assert.equal(tarPath("win32", { SystemRoot: "D:\\Win" }).toLowerCase(), join("D:\\Win", "System32", "tar.exe").toLowerCase());
  assert.match(tarPath("win32", {}), /Windows[\\/]System32[\\/]tar\.exe$/u);
  assert.equal(tarPath("linux", {}), "tar");
});

test("the installer runs hidden, and only reopens Squelch for a restart", () => {
  const quit = installCommand("C:/update/Fox", { relaunch: false });
  assert.equal(quit.command, "powershell.exe");
  assert.ok(quit.args.includes("-NoLaunch") && quit.args.includes("Hidden"));
  assert.ok(quit.args.some(arg => arg.endsWith("Install-Fox.ps1")));
  assert.ok(!installCommand("C:/update/Fox", { relaunch: true }).args.includes("-NoLaunch"));
});

test("without build info the updater stays off", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-updater-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const updater = createUpdater({ build: null, dataDir: dir, nodePath: "node", getMode: () => "auto", run: async () => { throw new Error("no git"); } });
  await updater.load();
  assert.equal(updater.snapshot().status, "unavailable");
  assert.equal((await updater.check()).status, "unavailable");
});

test("ask mode reports an update without building it", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-updater-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const changes = [];
  const updater = createUpdater({ build, dataDir: dir, nodePath: "node", getMode: () => "ask", run: fakeGit().run, onChange: snapshot => changes.push(snapshot.status) });
  const result = await updater.check();
  assert.equal(result.status, "found");
  assert.equal(result.notes.length, 2);
  assert.equal(updater.readyOutput(), null);
  assert.deepEqual(changes, ["checking", "found"]);
});

test("a build failure is reported, not thrown", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-updater-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = fakeGit();
  const run = async (command, args) => {
    if (args[2] === "archive") throw new Error("archive failed\nlong details");
    return git.run(command, args);
  };
  const updater = createUpdater({ build, dataDir: dir, nodePath: "node", getMode: () => "auto", run });
  const result = await updater.check();
  assert.equal(result.status, "error");
  assert.equal(result.error, "archive failed");
});

test("a ready update is remembered, and cleaned up once it's installed", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-updater-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = join(dir, "update", "Squelch");
  await mkdir(output, { recursive: true });
  await writeFile(join(output, "Install-Fox.ps1"), "");
  await writeFile(join(dir, "update-ready.json"), JSON.stringify({ commit: NEW, output, notes: [{ commit: "b", subject: "feat: x" }] }));
  const waiting = createUpdater({ build, dataDir: dir, nodePath: "node", getMode: () => "auto", run: fakeGit().run });
  const snapshot = await waiting.load();
  assert.equal(snapshot.status, "ready");
  assert.equal(snapshot.ready, true);
  assert.equal(waiting.readyOutput(), output);
  // A later check finding the same commit keeps it ready without rebuilding.
  assert.equal((await waiting.check()).status, "ready");

  const installed = createUpdater({ build: { ...build, commit: NEW }, dataDir: dir, nodePath: "node", getMode: () => "auto", run: fakeGit().run });
  assert.equal((await installed.load()).ready, false);
  await assert.rejects(readFile(join(dir, "update-ready.json")));
});

test("a ready update older than the installed build is dropped, never offered or installed", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-updater-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = join(dir, "update", "Squelch");
  await mkdir(output, { recursive: true });
  await writeFile(join(output, "Install-Fox.ps1"), "");
  // Built from OLD, but Squelch was since installed at NEW some other way.
  await writeFile(join(dir, "update-ready.json"), JSON.stringify({ commit: OLD, output, notes: [] }));
  const updater = createUpdater({ build: { ...build, commit: NEW }, dataDir: dir, nodePath: "node", getMode: () => "auto", run: fakeGit({ latest: NEW, ancestor: false }).run });
  const snapshot = await updater.load();
  assert.equal(snapshot.ready, false);
  assert.equal(updater.readyOutput(), null);
  await assert.rejects(readFile(join(dir, "update-ready.json")));
});

test("a check that finds nothing newer clears a leftover ready update", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-updater-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = join(dir, "update", "Squelch");
  await mkdir(output, { recursive: true });
  await writeFile(join(output, "Install-Fox.ps1"), "");
  await writeFile(join(dir, "update-ready.json"), JSON.stringify({ commit: NEW, output, notes: [] }));
  // Loaded while it still looked newer (merge-base says yes)...
  const git = fakeGit({ latest: OLD });
  const updater = createUpdater({ build, dataDir: dir, nodePath: "node", getMode: () => "auto", run: git.run });
  assert.equal((await updater.load()).ready, true);
  // ...but master is at the installed commit: nothing newer, so the leftover goes.
  const snapshot = await updater.check();
  assert.equal(snapshot.status, "current");
  assert.equal(snapshot.ready, false);
  assert.equal(updater.readyOutput(), null);
});
