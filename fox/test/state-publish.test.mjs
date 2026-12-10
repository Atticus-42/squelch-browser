import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const main = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "main.mjs"), "utf8").replaceAll("\r\n", "\n");

// main.mjs needs Electron, so these guard the wiring by reading the source.
test("settingsState reads password health from the cache, not a fresh decrypt of every login", () => {
  const body = main.slice(main.indexOf("async function settingsState"), main.indexOf("async function browserState"));
  assert.equal(body.includes("exportAll"), false);
  assert.match(body, /credentialHealth\(\)/u);
  assert.match(main, /credentialStore\.revision\?\.\(\)/u);
});

test("tab events are coalesced and do not push settings or rebuild the new tab page", () => {
  const onState = main.slice(main.indexOf("onState: () => {"), main.indexOf("win.escTap = createEscapeTap()"));
  assert.match(onState, /scheduleTabStatePush\(\)/u);
  assert.equal(onState.includes("publishBrowserState("), false);
  assert.equal(onState.includes("newTabPageUrl().then"), true);
  const memo = main.slice(main.indexOf("async function newTabPageUrl"), main.indexOf("function newTabPageFor"));
  assert.match(memo, /historyStore\?\.revision/u);
  assert.match(main, /publishBrowserState\(\{ tabsOnly: true \}\)/u);
});

test("one publish reads the settings once and shares them with every window", () => {
  const start = main.indexOf("async function publishBrowserState");
  const body = main.slice(start, main.indexOf("\n}\n", start));
  assert.equal(body.split("settingsStore.load()").length - 1, 1);
  assert.match(body, /browserState\(win, current\)/u);
});
