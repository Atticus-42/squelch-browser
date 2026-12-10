import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";

const foxDir = fileURLToPath(new URL("../", import.meta.url));

// "load, spread the whole snapshot, save" writes back every key as it was when load() returned, so
// a change another part of Squelch made to a different key in the meantime is silently undone.
// Writes go through settingsStore.patch(only the keys you change) or
// settingsStore.update(key, latest => next) instead, which run against the latest saved value.
const STALE_SPREAD = /settingsStore\.save\(\s*\{\s*\.\.\./u;

// The source Squelch ships, without private-only regions (they are reviewed separately).
function shippedLines(path) {
  let inPrivate = false;
  return readFileSync(path, "utf8").split(/\r?\n/u).map(line => {
    if (/@private-start/u.test(line)) inPrivate = true;
    const kept = inPrivate ? "" : line;
    if (/@private-end/u.test(line)) inPrivate = false;
    return kept;
  });
}

// Every main-process module under fox/, except tests, the e2e harness, renderer pages and vendored code.
function sourceFiles(directory = foxDir) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return ["test", "e2e", "ui", "vendor", "assets", "node_modules"].includes(entry.name) ? [] : sourceFiles(path);
    return entry.name.endsWith(".mjs") ? [path] : [];
  });
}

test("the scanner spots a stale whole-settings spread", () => {
  assert.match("await settingsStore.save({ ...settings, theme: 1 });", STALE_SPREAD);
  assert.match("await ctx.settingsStore.save({\n  ...await ctx.settingsStore.load(), a: 1 });", STALE_SPREAD);
  assert.doesNotMatch("await settingsStore.patch({ theme: 1 });", STALE_SPREAD);
  assert.doesNotMatch("await settingsStore.update(\"bookmarks\", list => [...list, item]);", STALE_SPREAD);
});

test("no settings write spreads a stale snapshot back over the whole file", () => {
  const files = sourceFiles();
  assert.ok(files.some(file => file.endsWith("main.mjs")) && files.some(file => file.includes("features")), "the scan reaches main.mjs and features/");
  const found = [];
  for (const file of files) {
    const source = shippedLines(file).join("\n");
    for (const match of source.matchAll(new RegExp(STALE_SPREAD.source, "gu"))) {
      found.push(`${relative(foxDir, file)}:${source.slice(0, match.index).split("\n").length}`);
    }
  }
  assert.deepEqual(found, [], `Use settingsStore.patch() or settingsStore.update() instead of save({ ...snapshot }):\n${found.join("\n")}`);
});
