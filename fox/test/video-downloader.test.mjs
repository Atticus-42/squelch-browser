import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks } from "node:module";

const userData = await mkdtemp(join(tmpdir(), "fox-video-"));
after(() => rm(userData, { recursive: true, force: true }));
await mkdir(join(userData, "tools"));
await writeFile(join(userData, "tools", "cookies-crash.txt"), "stale secret");
const electronUrl = "data:text/javascript," + encodeURIComponent(`
  export const app = { getPath: () => ${JSON.stringify(userData)} };
  export const dialog = {}; export const net = {};
  export const ipcMain = { handle() {} };
`);
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    return specifier === "electron" ? { url: electronUrl, shortCircuit: true } : nextResolve(specifier, context);
  }
});
const downloader = await import("../features/video-downloader.mjs");
hook.deregister();

const cases = [
  ["co.uk", "www.bbc.co.uk", [".bbc.co.uk", ".media.bbc.co.uk", "www.bbc.co.uk", ".www.bbc.co.uk", ".other.co.uk", ".co.uk", "bbc.co.uk"], [0, 1, 2, 3]],
  ["com.au", "www.abc.com.au", [".abc.com.au", ".video.abc.com.au", "www.abc.com.au", ".other.com.au", ".com.au", "abc.com.au"], [0, 1, 2]],
  ["private github.io suffix", "www.alice.github.io", [".alice.github.io", ".cdn.alice.github.io", "www.alice.github.io", ".bob.github.io", ".github.io", "alice.github.io"], [0, 1, 2]],
  ["IP host", "127.0.0.1", ["127.0.0.1", ".127.0.0.1", "0.0.1", ".0.0.1", "127.0.0.2"], [0, 1]],
  ["host-only", "www.example.com", ["www.example.com", "example.com", "cdn.example.com", ".example.com", ".cdn.example.com", ".badexample.com"], [0, 3, 4]]
];

for (const [label, host, domains, expected] of cases) {
  test(`cookie file scopes ${label} cookies to the page site`, async () => {
    const cookies = domains.map((domain, index) => ({ domain, name: `cookie${index}`, value: `secret${index}`, path: "/", secure: true, expirationDate: 2000000000 }));
    const file = await downloader.cookieFileFor({ session: { cookies: { get: async () => cookies } } }, `https://${host}/video`);
    assert.ok(file);
    try {
      const rows = (await readFile(file, "utf8")).split("\n").filter(line => line && !line.startsWith("#"));
      assert.deepEqual(rows.map(line => line.split("\t")[5]), expected.map(index => `cookie${index}`));
    } finally {
      await rm(file, { force: true });
    }
  });
}

test("sweeps only leftover cookie files in the tools folder", async t => {
  const folder = await mkdtemp(join(tmpdir(), "fox-cookie-sweep-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  for (const name of ["cookies-old.txt", "cookies-second.txt", "cookies-keep.json", "other.txt", "yt-dlp.exe"]) await writeFile(join(folder, name), name);
  await mkdir(join(folder, "cookies-directory.txt"));
  await writeFile(join(folder, "cookies-directory.txt", "cookies-nested.txt"), "keep");
  assert.equal(typeof downloader.sweepCookieFiles, "function");
  await downloader.sweepCookieFiles(folder);
  assert.deepEqual((await readdir(folder)).sort(), ["cookies-directory.txt", "cookies-keep.json", "other.txt", "yt-dlp.exe"]);
  assert.equal(await readFile(join(folder, "cookies-directory.txt", "cookies-nested.txt"), "utf8"), "keep");
  await downloader.sweepCookieFiles(folder);
  await downloader.sweepCookieFiles(join(folder, "missing"));
});

test("downloader initialization sweeps cookie files left by a crash", async () => {
  downloader.registerVideoDownloader();
  // Cookie creation must wait for the startup sweep, so it cannot remove a
  // newly created file while another download is using it.
  await downloader.cookieFileFor({ session: { cookies: { get: async () => [] } } }, "https://example.com/");
  assert.deepEqual(await readdir(join(userData, "tools")), []);
});
