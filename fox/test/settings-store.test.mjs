import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSettingsStore } from "../settings-store.mjs";

test("persists Squelch settings across store instances", async t => {
const directory = await mkdtemp(join(tmpdir(), "fox-settings-"));
t.after(() => rm(directory, { recursive: true, force: true }));
const path = join(directory, "settings.json");
const store = createSettingsStore({ filePath: path });
const settings = { theme: "dark", ui: { verticalTabs: true } };
await store.save(settings);
assert.deepEqual(JSON.parse(await readFile(path, "utf8")), settings);
const reloaded = createSettingsStore({ filePath: path });
assert.deepEqual(await reloaded.load(), settings);
});
