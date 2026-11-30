import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { crxDownloadUrl, idFromPublicKey, isWebStoreDetailPage, openCrx, readFields, unpackCrx, webStoreId } from "../crx.mjs";
import { runCommand, tarPath } from "../updater.mjs";

const UBO = "ddkjiahejlhfcafbddmgiahcphecmpfh";

/* Builds a real CRX3 file signed with a fresh key, the way the Chrome Web Store serves them. */
function varint(value) {
  const bytes = [];
  while (value > 127) {
    bytes.push((value & 127) | 128);
    value = Math.floor(value / 128);
  }
  bytes.push(value);
  return Buffer.from(bytes);
}
const field = (number, bytes) => Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]);

function makeCrx(zip, { tamper = false } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const id = idFromPublicKey(spki);
  const crxId = Buffer.from([...id].map(char => char.charCodeAt(0) - 97).reduce((bytes, nibble, index) => {
    if (index % 2 === 0) bytes.push(nibble << 4);
    else bytes[bytes.length - 1] |= nibble;
    return bytes;
  }, []));
  const signedHeader = field(1, crxId);
  const prefix = Buffer.from("CRX3 SignedData\x00", "latin1");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(signedHeader.length);
  const signature = sign("sha256", Buffer.concat([prefix, length, signedHeader, zip]), privateKey);
  const header = Buffer.concat([field(2, Buffer.concat([field(1, spki), field(2, signature)])), field(10000, signedHeader)]);
  const start = Buffer.alloc(12);
  start.write("Cr24", 0, "latin1");
  start.writeUInt32LE(3, 4);
  start.writeUInt32LE(header.length, 8);
  const body = Buffer.from(zip);
  if (tamper) body[body.length - 1] ^= 1;
  return { id, file: Buffer.concat([start, header, body]), spki };
}

test("finds the extension ID in Chrome Web Store links", () => {
  assert.equal(webStoreId(`https://chromewebstore.google.com/detail/ublock-origin-lite/${UBO}`), UBO);
  assert.equal(webStoreId(`https://chromewebstore.google.com/detail/${UBO}?hl=en`), UBO);
  assert.equal(webStoreId(`https://chrome.google.com/webstore/detail/name/${UBO}`), UBO);
  assert.equal(webStoreId(UBO), UBO);
  assert.equal(webStoreId(`http://chromewebstore.google.com/detail/x/${UBO}`), null, "not over plain HTTP");
  assert.equal(webStoreId(`https://evil.example/detail/x/${UBO}`), null);
  assert.equal(webStoreId("https://chromewebstore.google.com/category/extensions"), null);
  assert.equal(webStoreId("not a link"), null);
  assert.equal(isWebStoreDetailPage(`https://chromewebstore.google.com/detail/x/${UBO}`), true);
  assert.equal(isWebStoreDetailPage(UBO), false);
});

test("downloads from Google's update service for the given ID", () => {
  const url = new URL(crxDownloadUrl(UBO, "140.0.7339.0"));
  assert.equal(url.hostname, "clients2.google.com");
  assert.equal(url.searchParams.get("prodversion"), "140.0.7339.0");
  assert.match(url.searchParams.get("x"), new RegExp(`id=${UBO}`, "u"));
  assert.equal(new URL(crxDownloadUrl(UBO, "bad version")).searchParams.get("prodversion"), "140.0.0.0");
});

test("reads protobuf fields, including large field numbers", () => {
  const fields = readFields(Buffer.concat([field(1, Buffer.from("a")), field(10000, Buffer.from("bc"))]));
  assert.deepEqual(fields.map(item => [item.field, item.value.toString()]), [[1, "a"], [10000, "bc"]]);
  assert.throws(() => readFields(Buffer.from([0x0a, 0x05, 0x01])), /Broken/u);
});

test("accepts a correctly signed CRX and refuses tampered, mislabeled or foreign files", () => {
  const zip = Buffer.from("PK\x03\x04 pretend zip");
  const crx = makeCrx(zip);
  const opened = openCrx(crx.file, crx.id);
  assert.equal(opened.id, crx.id);
  assert.deepEqual(Buffer.from(opened.zip), zip);
  assert.deepEqual(Buffer.from(opened.publicKey), Buffer.from(crx.spki));
  assert.throws(() => openCrx(makeCrx(zip, { tamper: true }).file, undefined), /signature/u);
  assert.throws(() => openCrx(crx.file, UBO), /different extension/u);
  assert.throws(() => openCrx(Buffer.from("PK\x03\x04 plain zip file"), crx.id), /isn't a Chrome extension/u);
  const crx2 = Buffer.from(crx.file);
  crx2.writeUInt32LE(2, 4);
  assert.throws(() => openCrx(crx2, crx.id), /CRX3/u);
});

test("unpacks with Windows' tar, keeps the store ID via the manifest key, and drops _metadata", { skip: process.platform !== "win32" }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-crx-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, "source");
  await mkdir(join(source, "_metadata"), { recursive: true });
  await mkdir(join(source, "_locales", "en"), { recursive: true });
  await writeFile(join(source, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "__MSG_name__", version: "1.2.3", default_locale: "en" }));
  await writeFile(join(source, "_metadata", "verified_contents.json"), "{}");
  await writeFile(join(source, "_locales", "en", "messages.json"), JSON.stringify({ name: { message: "Test Extension" } }));
  const zipFile = join(dir, "ext.zip");
  await runCommand(tarPath(), ["-a", "-cf", zipFile, "-C", source, "manifest.json", "_metadata", "_locales"]);
  const crx = makeCrx(await readFile(zipFile));
  const folder = join(dir, "extensions");
  await mkdir(folder);
  const result = await unpackCrx(openCrx(crx.file, crx.id), folder, { run: runCommand, tar: tarPath() });
  assert.equal(result.path, join(folder, crx.id));
  assert.equal(result.manifest.version, "1.2.3");
  assert.equal(result.manifest.key, Buffer.from(crx.spki).toString("base64"));
  assert.equal(existsSync(join(result.path, "_metadata")), false);
  assert.equal(existsSync(join(result.path, "_locales", "en", "messages.json")), true);
  assert.equal(existsSync(join(folder, `${crx.id}.zip`)), false, "the downloaded zip is cleaned up");
  // Updating replaces the old copy.
  await writeFile(join(result.path, "stale.txt"), "old");
  await unpackCrx(openCrx(crx.file, crx.id), folder, { run: runCommand, tar: tarPath() });
  assert.equal(existsSync(join(result.path, "stale.txt")), false);
});
