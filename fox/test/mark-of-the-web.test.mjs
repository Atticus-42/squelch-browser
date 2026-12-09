import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markFromWeb, zoneIdentifier, zoneUrl } from "../mark-of-the-web.mjs";

test("the Zone.Identifier text says Internet and names where the file came from, without secrets", () => {
  assert.equal(zoneIdentifier({ url: "https://user:pw@cdn.example/files/setup.exe?token=abc#x", referrer: "https://site.example/page?session=1" }),
    "[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://site.example/page\r\nHostUrl=https://cdn.example/files/setup.exe\r\n");
  assert.equal(zoneIdentifier({ url: "https://cdn.example/a.zip" }), "[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://cdn.example/a.zip\r\n");
});

test("a private window's download is still marked, but without addresses", () => {
  assert.equal(zoneIdentifier({ url: "https://cdn.example/a.exe", referrer: "https://site.example/", isPrivate: true }), "[ZoneTransfer]\r\nZoneId=3\r\n");
});

test("only web addresses are recorded", () => {
  for (const value of ["blob:https://site.example/1", "data:text/plain,x", "file:///C:/x", "", null, "not a url"]) assert.equal(zoneUrl(value), "");
  assert.equal(zoneUrl("http://example.com/a?b#c"), "http://example.com/a");
});

test("marking never fails a download", async () => {
  const logged = [];
  const failing = await markFromWeb("C:\\x\\file.exe", {}, { platform: "win32", exists: async () => {}, write: async () => { throw new Error("not NTFS"); }, log: message => logged.push(message) });
  assert.equal(failing, false);
  assert.match(logged[0], /not NTFS/u);
  assert.equal(await markFromWeb("C:\\x\\gone.exe", {}, { platform: "win32", exists: async () => { throw new Error("ENOENT"); }, write: async () => assert.fail("must not create the file"), log: () => {} }), false);
  assert.equal(await markFromWeb("/tmp/file", {}, { platform: "linux", write: async () => assert.fail("Windows only") }), false);
});

test("writes a real Zone.Identifier stream on NTFS", { skip: process.platform !== "win32" && "Windows only" }, async () => {
  const folder = await mkdtemp(join(tmpdir(), "squelch-motw-"));
  try {
    const file = join(folder, "setup.exe");
    await writeFile(file, "MZ");
    assert.equal(await markFromWeb(file, { url: "https://cdn.example/setup.exe?sig=1", referrer: "https://site.example/" }), true);
    assert.equal(await readFile(`${file}:Zone.Identifier`, "utf8"), "[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://site.example/\r\nHostUrl=https://cdn.example/setup.exe\r\n");
    assert.equal(await readFile(file, "utf8"), "MZ", "the file itself is untouched");
    assert.equal(await markFromWeb(join(folder, "missing.exe"), {}, { log: () => {} }), false);
    assert.equal(existsSync(join(folder, "missing.exe")), false);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
