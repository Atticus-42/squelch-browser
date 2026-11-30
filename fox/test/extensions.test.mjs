import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { compatibility, createExtensionRegistry, localizedName, newerVersion, permissionWarnings, updateCheckUrl } from "../extensions.mjs";

const ID = "nngceckbapebfimnlniiiahkandclblb";

test("explains what an extension can access, like Chrome's add dialog", () => {
  assert.deepEqual(permissionWarnings({ host_permissions: ["<all_urls>"], permissions: ["clipboardRead", "notifications", "storage"] }), [
    "Read and change all your data on all websites", "Read what you copy and paste", "Show notifications"
  ]);
  assert.deepEqual(permissionWarnings({ content_scripts: [{ matches: ["https://*.github.com/*", "https://gist.github.com/*"] }] }), [
    "Read and change your data on *.github.com, gist.github.com"
  ]);
  assert.deepEqual(permissionWarnings({ permissions: ["storage"] }), []);
});

test("flags Chrome features Electron lacks, and blockers that can't work at all", () => {
  const bitwarden = compatibility({ permissions: ["tabs", "storage", "nativeMessaging", "contextMenus"], content_scripts: [{ matches: ["<all_urls>"] }] });
  assert.equal(bitwarden.works, true);
  assert.deepEqual(bitwarden.missing, ["talking to desktop apps"]);
  const uboLite = compatibility({ permissions: ["declarativeNetRequest", "storage"] });
  assert.equal(uboLite.works, false);
  assert.equal(compatibility({ permissions: ["storage"] }).missing.length, 0);
});

test("uses the extension's own translated name", () => {
  assert.equal(localizedName({ name: "__MSG_extName__" }, { extname: { message: "Bitwarden Password Manager" } }), "Bitwarden Password Manager");
  assert.equal(localizedName({ name: "Dark Reader" }), "Dark Reader");
  assert.equal(localizedName({}), "Extension");
});

test("reads the store's update answer", () => {
  assert.equal(newerVersion(`<gupdate><app status="ok"><updatecheck codebase="https://x" status="ok" version="4.9.133"/></app></gupdate>`), "4.9.133");
  assert.equal(newerVersion(`<gupdate><app status="ok"><updatecheck status="noupdate"/></app></gupdate>`), null);
  assert.equal(newerVersion("garbage"), null);
  assert.match(decodeURIComponent(updateCheckUrl(ID, "1.0", "140.0.0.0")), new RegExp(`id=${ID}&v=1\\.0`, "u"));
});

test("keeps the installed list: add (pinned by default), toggle, update, remove", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-extensions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, "extensions.json");
  let clock = 1000;
  const registry = createExtensionRegistry({ filePath, now: () => clock });
  assert.deepEqual(await registry.load(), []);
  const added = await registry.add({ id: ID, name: "Bitwarden", version: "1.0" });
  assert.deepEqual(added, { id: ID, name: "Bitwarden", version: "1.0", enabled: true, pinned: true, installedAt: 1000, updatedAt: 1000 });
  clock = 2000;
  await registry.update(ID, { enabled: false, pinned: false, version: "1.1" });
  const reloaded = createExtensionRegistry({ filePath });
  const [saved] = await reloaded.load();
  assert.equal(saved.enabled, false);
  assert.equal(saved.pinned, false);
  assert.equal(saved.version, "1.1");
  assert.equal(saved.updatedAt, 2000);
  assert.equal(await registry.update("a".repeat(32), { enabled: true }), null);
  assert.equal(await registry.remove(ID), true);
  assert.equal(await registry.remove(ID), false);
  assert.deepEqual(JSON.parse(await readFile(filePath, "utf8")), []);
});

test("ignores a broken or tampered list", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-extensions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, "extensions.json");
  await writeFile(filePath, JSON.stringify([{ id: "../../evil", name: "x" }, { id: ID, name: "ok", enabled: "yes" }]));
  const list = await createExtensionRegistry({ filePath }).load();
  assert.deepEqual(list.map(item => item.id), [ID]);
  await writeFile(filePath, "{");
  assert.deepEqual(await createExtensionRegistry({ filePath }).load(), []);
});
