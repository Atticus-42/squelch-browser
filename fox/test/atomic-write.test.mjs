import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { atomicWriteFile, atomicWriteFileSync, atomicWriteJson, atomicWriteJsonSync } from "../atomic-write.mjs";

const fail = code => Object.assign(new Error(code), { code });

// A fake fs that records calls; rename fails with the given codes first, then succeeds.
function fakeFs(codes) {
  const calls = [];
  const queue = [...codes];
  const written = new Set();
  const rename = (from, to) => {
    calls.push(["rename", to]);
    const code = queue.shift();
    if (code) throw fail(code);
    written.delete(from);
  };
  return {
    calls, written,
    mkdirSync() {}, writeFileSync(p) { written.add(p); },
    renameSync: rename, rmSync(p) { calls.push(["rm"]); written.delete(p); },
    mkdir: async () => {}, writeFile: async p => { written.add(p); },
    rename: async (...args) => rename(...args), rm: async p => { calls.push(["rm"]); written.delete(p); }
  };
}

test("sync: retries a locked rename with jittered pauses, then succeeds", () => {
  const fs = fakeFs(["EPERM", "EBUSY"]);
  const pauses = [];
  atomicWriteFileSync("C:/x/a.json", "{}", { fs, sleep: ms => pauses.push(ms), random: () => 0.5 });
  assert.equal(fs.calls.filter(c => c[0] === "rename").length, 3);
  assert.deepEqual(pauses, [100, 100]);
  assert.equal(fs.written.size, 0);
});

test("sync: gives up after four retries, removes the temp file and throws", () => {
  const fs = fakeFs(Array(10).fill("EACCES"));
  assert.throws(() => atomicWriteFileSync("C:/x/a.json", "{}", { fs, sleep() {} }), { code: "EACCES" });
  assert.equal(fs.calls.filter(c => c[0] === "rename").length, 5);
  assert.equal(fs.calls.filter(c => c[0] === "rm").length, 1);
  assert.equal(fs.written.size, 0);
});

test("sync: a non-retryable error throws at once", () => {
  const fs = fakeFs(["ENOSPC"]);
  assert.throws(() => atomicWriteFileSync("C:/x/a.json", "{}", { fs, sleep() { assert.fail("must not wait"); } }), { code: "ENOSPC" });
  assert.equal(fs.calls.filter(c => c[0] === "rename").length, 1);
  assert.equal(fs.written.size, 0);
});

test("async: retries then succeeds, gives up cleanly, and throws non-retryable errors at once", async () => {
  let fs = fakeFs(["EBUSY", "EPERM", "EACCES"]);
  await atomicWriteFile("C:/x/a.json", "{}", { fs, sleep: async () => {} });
  assert.equal(fs.calls.filter(c => c[0] === "rename").length, 4);

  fs = fakeFs(Array(10).fill("EPERM"));
  await assert.rejects(atomicWriteFile("C:/x/a.json", "{}", { fs, sleep: async () => {} }), { code: "EPERM" });
  assert.equal(fs.calls.filter(c => c[0] === "rename").length, 5);
  assert.equal(fs.written.size, 0);

  fs = fakeFs(["EIO"]);
  await assert.rejects(atomicWriteFile("C:/x/a.json", "{}", { fs, sleep: async () => assert.fail("no wait") }), { code: "EIO" });
  assert.equal(fs.calls.filter(c => c[0] === "rename").length, 1);
  assert.equal(fs.written.size, 0);
});

test("writes real files, replaces old content and leaves no temp files", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-atomic-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "sub", "data.json");
  await atomicWriteJson(file, { a: 1 });
  atomicWriteJsonSync(file, { a: 2 });
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { a: 2 });
  await writeFile(join(dir, "other"), "x");
  assert.deepEqual(await readdir(join(dir, "sub")), ["data.json"]);
});
