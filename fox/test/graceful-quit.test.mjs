import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Updating must never force-kill Squelch mid-save: the installers ask it to quit with --quit and
// give it longer than sync's 8 s shutdown hold before any force-kill.
const read = name => readFileSync(new URL(`../../scripts/installer/${name}`, import.meta.url), "utf8");

test("Install-Fox.ps1 asks Squelch to quit, waits 12 s, and only then force-stops", () => {
  const script = read("Install-Fox.ps1");
  const quit = script.indexOf("--quit");
  const wait = script.search(/12/u);
  const force = script.indexOf("Stop-Process -Force");
  assert.ok(quit > 0, "runs the exe with --quit");
  assert.ok(wait > quit, "waits 12 s after --quit");
  assert.ok(force > wait, "force-stops only after the wait");
  assert.doesNotMatch(script, /CloseMainWindow/u);
  assert.doesNotMatch(script, /Start-Sleep -Seconds 3\b/u);
});

test("squelch.iss runs the installed exe with --quit and waits up to 12 s before closing applications", () => {
  const script = read("squelch.iss");
  assert.match(script, /--quit/u);
  assert.match(script, /12000/u);
  assert.match(script, /function InitializeSetup/u);
});

test("main.mjs quits through the normal path on --quit and never opens a window for it", () => {
  const main = readFileSync(new URL("../main.mjs", import.meta.url), "utf8");
  assert.match(main, /wantsQuit\(process\.argv\)/u);
  assert.match(main, /second-instance[\s\S]{0,200}wantsQuit\(argv\)[\s\S]{0,120}app\.quit\(\)/u);
});
