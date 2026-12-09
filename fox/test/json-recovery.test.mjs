import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CORRUPT_KEEP, describeRecovery, readJsonRecovering, writeJsonAtomic } from "../json-recovery.mjs";

const parse = raw => {
  const value = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("not an object");
  return value;
};
const empty = () => ({ fresh: true });

async function folder(t) {
  const directory = await mkdtemp(join(tmpdir(), "fox-recovery-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const corruptFiles = async directory => (await readdir(directory)).filter(name => name.includes(".corrupt-")).sort();

test("a missing file is just empty, with nothing to report", async t => {
  const directory = await folder(t);
  const result = await readJsonRecovering({ filePath: join(directory, "data.json"), parse, empty });
  assert.deepEqual(result, { value: { fresh: true } });
});

test("corrupt, truncated, empty and wrong-shaped files are set aside and replaced by defaults", async t => {
  for (const [label, content] of [["garbage", "not json at all"], ["truncated", '{"a": 1, "b": [1, 2'], ["empty", ""], ["blank", "  \n"], ["array", "[1]"], ["null", "null"]]) {
    const directory = await folder(t);
    const filePath = join(directory, "data.json");
    await writeFile(filePath, content);
    const result = await readJsonRecovering({ filePath, parse, empty, now: () => Date.UTC(2026, 11, 9, 10, 15, 30) });
    assert.deepEqual(result.value, { fresh: true }, label);
    assert.equal(result.recovery.restoredFromBackup, false, label);
    assert.equal(result.recovery.movedTo, `${filePath}.corrupt-20261209T101530`, label);
    assert.equal(await readFile(result.recovery.movedTo, "utf8"), content, `${label}: the old file is kept untouched`);
    await assert.rejects(readFile(filePath), { code: "ENOENT" }, `${label}: nothing damaged is left in place`);
  }
});

test("the newest valid backup is restored, written back as the real file, and the damaged file kept", async t => {
  const directory = await folder(t);
  const filePath = join(directory, "data.json");
  await writeFile(filePath, "{broken");
  await writeFile(`${filePath}.bak`, JSON.stringify({ kept: "yes" }));
  const result = await readJsonRecovering({ filePath, parse, empty });
  assert.deepEqual(result.value, { kept: "yes" });
  assert.equal(result.recovery.restoredFromBackup, true);
  assert.deepEqual(JSON.parse(await readFile(filePath, "utf8")), { kept: "yes" });
  assert.equal(await readFile(result.recovery.movedTo, "utf8"), "{broken");
});

test("a damaged backup is ignored and backups can be switched off", async t => {
  const directory = await folder(t);
  const filePath = join(directory, "data.json");
  await writeFile(filePath, "{broken");
  await writeFile(`${filePath}.bak`, "[also broken");
  assert.deepEqual((await readJsonRecovering({ filePath, parse, empty })).value, { fresh: true });

  await writeFile(filePath, "{broken");
  await writeFile(`${filePath}.bak`, JSON.stringify({ kept: "yes" }));
  const result = await readJsonRecovering({ filePath, parse, empty, backup: false });
  assert.deepEqual(result.value, { fresh: true });
  assert.equal(result.recovery.restoredFromBackup, false);
});

test("only the newest three set-aside files are kept", async t => {
  const directory = await folder(t);
  const filePath = join(directory, "data.json");
  for (let second = 1; second <= 5; second++) {
    await writeFile(filePath, `{broken ${second}`);
    await readJsonRecovering({ filePath, parse, empty, now: () => Date.UTC(2026, 11, 9, 10, 0, second) });
  }
  const kept = await corruptFiles(directory);
  assert.equal(CORRUPT_KEEP, 3);
  assert.deepEqual(kept, ["data.json.corrupt-20261209T100003", "data.json.corrupt-20261209T100004", "data.json.corrupt-20261209T100005"]);
  assert.equal(await readFile(join(directory, kept[2]), "utf8"), "{broken 5");
});

test("a file that cannot be read for another reason is reported, not treated as damage", async t => {
  const directory = await folder(t);
  // A directory where the file should be: reading it fails with EISDIR, which is not damage.
  const filePath = join(directory, "data.json");
  await mkdir(filePath);
  await assert.rejects(readJsonRecovering({ filePath, parse, empty }), { code: "EISDIR" });
  assert.deepEqual(await corruptFiles(directory), []);
});

test("writing keeps the previous valid file as a backup but never lets damage replace it", async t => {
  const directory = await folder(t);
  const filePath = join(directory, "data.json");
  await writeJsonAtomic({ filePath, text: '{"v":1}', backup: true, parse });
  await assert.rejects(readFile(`${filePath}.bak`), { code: "ENOENT" }, "nothing to back up on the first write");
  await writeJsonAtomic({ filePath, text: '{"v":2}', backup: true, parse });
  assert.equal(await readFile(`${filePath}.bak`, "utf8"), '{"v":1}');
  await writeFile(filePath, "{broken");
  await writeJsonAtomic({ filePath, text: '{"v":3}', backup: true, parse });
  assert.equal(await readFile(`${filePath}.bak`, "utf8"), '{"v":1}', "the damaged file did not overwrite the last good backup");
  assert.equal(await readFile(filePath, "utf8"), '{"v":3}');
  assert.deepEqual((await readdir(directory)).filter(name => name.endsWith(".tmp")), [], "no temporary files left behind");
});

test("without the backup option no .bak is written", async t => {
  const directory = await folder(t);
  const filePath = join(directory, "data.json");
  await writeJsonAtomic({ filePath, text: '{"v":1}' });
  await writeJsonAtomic({ filePath, text: '{"v":2}' });
  assert.deepEqual((await readdir(directory)).sort(), ["data.json"]);
});

test("the notice names the kept file, or the backup when one was used", () => {
  assert.equal(describeRecovery("settings", { movedTo: "C:\\p\\settings.json.corrupt-20261209T101530", restoredFromBackup: false }),
    "Squelch reset damaged settings; your old file was kept as settings.json.corrupt-20261209T101530");
  assert.equal(describeRecovery("settings", { movedTo: "C:\\p\\settings.json.corrupt-1", restoredFromBackup: true }),
    "Squelch restored your settings from a backup; the damaged file was kept as settings.json.corrupt-1");
  assert.equal(describeRecovery("settings", { movedTo: null, restoredFromBackup: false }), "Squelch reset damaged settings");
  assert.ok(describeRecovery("settings", { movedTo: "C:\\p\\settings.json.corrupt-20261209T101530", restoredFromBackup: true }).length <= 120, "fits the toast");
});
