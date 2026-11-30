import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { icoFromBitmaps } from "../ico.mjs";
import { createSiteIcons, hostKey } from "../jump-icons.mjs";
import { buildJumpList } from "../jump-list.mjs";

const solid = (size, [b, g, r, a]) => Buffer.alloc(size * size * 4).fill(Buffer.from([b, g, r, a]));

test("writes a valid .ico with one 32-bit image per size", () => {
  const ico = icoFromBitmaps([{ size: 16, bgra: solid(16, [1, 2, 3, 255]) }, { size: 32, bgra: solid(32, [4, 5, 6, 128]) }]);
  assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)], [0, 1, 2]);
  const first = { width: ico.readUInt8(6), bits: ico.readUInt16LE(12), bytes: ico.readUInt32LE(14), offset: ico.readUInt32LE(18) };
  assert.deepEqual([first.width, first.bits], [16, 32]);
  assert.equal(first.offset, 6 + 32);
  assert.equal(first.bytes, 40 + 16 * 16 * 4 + 4 * 16);
  assert.equal(ico.readInt32LE(first.offset + 8), 32, "a DIB's height counts the mask rows too");
  assert.deepEqual([...ico.subarray(first.offset + 40, first.offset + 44)], [1, 2, 3, 255]);
  assert.equal(ico.length, ico.readUInt32LE(6 + 16 + 12) + ico.readUInt32LE(6 + 16 + 8));
});

test("site icons come from the site, are saved once, and failures are not retried at once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squelch-jump-"));
  try {
    const asked = [];
    const icons = createSiteIcons({
      dir,
      fetchImage: async url => { asked.push(url); return url.includes("broken") ? null : Buffer.from("img"); },
      decode: (_bytes, sizes) => sizes.map(size => ({ size, bgra: solid(size, [0, 0, 0, 255]) }))
    });
    const path = await icons.iconFor("https://www.youtube.com/watch?v=1", "https://www.youtube.com/s/favicon.ico");
    assert.equal(path, join(dir, "www.youtube.com.ico"));
    assert.ok(existsSync(path) && readFileSync(path).readUInt16LE(2) === 1);
    assert.deepEqual(asked, ["https://www.youtube.com/s/favicon.ico"]);
    await icons.iconFor("https://www.youtube.com/feed");
    assert.equal(asked.length, 1, "a saved icon is reused");
    assert.equal(await icons.iconFor("https://broken.example/"), null);
    assert.deepEqual(asked.slice(1), ["https://broken.example/favicon.ico"]);
    await icons.iconFor("https://broken.example/again");
    assert.equal(asked.length, 2, "a site whose icon failed is not asked again straight away");
    assert.equal(await icons.iconFor("file:///C:/notes.html"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("host keys are safe file names and only for web addresses", () => {
  assert.equal(hostKey("https://Mail.Example.com:8443/x"), "mail.example.com");
  assert.equal(hostKey("ftp://example.com/"), null);
  assert.equal(hostKey("not a url"), null);
});

test("the menu uses each site's icon and each task's own icon", () => {
  const exe = String.raw`C:\Squelch\Squelch Browser.exe`;
  const list = buildJumpList({
    exe,
    frequent: [{ url: "https://a.example/", title: "A" }, { url: "https://b.example/", title: "B" }],
    siteIcon: url => (url.startsWith("https://a.") ? String.raw`C:\icons\a.ico` : null),
    taskIcons: { "--private": String.raw`C:\icons\private.ico` }
  });
  assert.deepEqual(list[0].items.map(item => item.iconPath), [String.raw`C:\icons\a.ico`, exe]);
  const tasks = list.at(-1).items;
  assert.equal(tasks.find(item => item.args === "--private").iconPath, String.raw`C:\icons\private.ico`);
  assert.equal(tasks.find(item => item.args === "--new-window").iconPath, exe);
});
