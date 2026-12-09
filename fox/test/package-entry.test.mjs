import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function packageManifest() {
  return JSON.parse(await readFile(resolve(projectRoot, "package.json"), "utf8"));
}

test("Electron resolves Squelch's main process entry from the package root", async () => {
  const manifest = await packageManifest();
  assert.equal(manifest.main, "fox/main.mjs");
  await stat(resolve(projectRoot, manifest.main));
});

test("the Windows x64 packaging command invokes the local Squelch packager", async () => {
  const manifest = await packageManifest();
  assert.equal(manifest.scripts["package:fox:win32-x64"], "node scripts/package-fox.mjs");
});

