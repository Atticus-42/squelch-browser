// Chrome Web Store extensions: find the ID in a store link, download the CRX, check that it's
// signed by the extension's own key (the key the ID comes from), and unpack it for Electron.
// No zip library: Windows' own tar (bsdtar) unpacks zips and refuses paths that escape the folder.
import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const ID = /^[a-p]{32}$/u;
const CRX_MAGIC = "Cr24";
const SIGNED_DATA_PREFIX = Buffer.from("CRX3 SignedData\x00", "latin1");
export const MAX_CRX_BYTES = 200 * 1024 * 1024;

// "https://chromewebstore.google.com/detail/ublock-origin-lite/ddkjiahejlhfcafbddmgiahcphecmpfh"
// (or the old chrome.google.com/webstore/detail/... links, or a bare ID) -> the ID.
export function webStoreId(input) {
  const text = String(input ?? "").trim();
  if (ID.test(text)) return text;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const storeHost = url.hostname === "chromewebstore.google.com" || (url.hostname === "chrome.google.com" && url.pathname.startsWith("/webstore/"));
  if (url.protocol !== "https:" || !storeHost) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (!parts.includes("detail")) return null;
  return parts.find(part => ID.test(part)) ?? null;
}

export function isWebStoreDetailPage(url) {
  return Boolean(webStoreId(url)) && !ID.test(String(url ?? "").trim());
}

export function crxDownloadUrl(id, chromeVersion) {
  const version = /^\d+(\.\d+){0,3}$/u.test(String(chromeVersion ?? "")) ? chromeVersion : "140.0.0.0";
  const x = encodeURIComponent(`id=${id}&installsource=ondemand&uc`);
  return `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=${version}&acceptformat=crx3&x=${x}`;
}

// The extension ID is the first 16 bytes of SHA-256(public key), written with the letters a-p.
export function idFromPublicKey(publicKey) {
  return idFromBytes(createHash("sha256").update(publicKey).digest().subarray(0, 16));
}

function idFromBytes(bytes) {
  return [...bytes].map(byte => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join("");
}

/* A minimal protobuf reader: just enough for the CRX3 header. */
function readVarint(buffer, state) {
  let result = 0;
  let shift = 0;
  while (state.offset < buffer.length) {
    const byte = buffer[state.offset++];
    result += (byte & 0x7f) * 2 ** shift;
    if (!(byte & 0x80)) return result;
    shift += 7;
    if (shift > 49) break;
  }
  throw new Error("Broken extension file header.");
}

export function readFields(buffer) {
  const fields = [];
  const state = { offset: 0 };
  while (state.offset < buffer.length) {
    const key = readVarint(buffer, state);
    const field = Math.floor(key / 8);
    const type = key % 8;
    if (type === 0) fields.push({ field, value: readVarint(buffer, state) });
    else if (type === 2) {
      const length = readVarint(buffer, state);
      if (state.offset + length > buffer.length) throw new Error("Broken extension file header.");
      fields.push({ field, value: buffer.subarray(state.offset, state.offset + length) });
      state.offset += length;
    } else if (type === 5) state.offset += 4;
    else if (type === 1) state.offset += 8;
    else throw new Error("Broken extension file header.");
  }
  return fields;
}

// Checks a CRX3 file and returns its zip and public key. The file must carry a valid signature by
// the key whose hash is the expected extension ID, so a tampered download is refused.
export function openCrx(file, expectedId) {
  const buffer = Buffer.from(file);
  if (buffer.length < 12 || buffer.toString("latin1", 0, 4) !== CRX_MAGIC) throw new Error("That isn't a Chrome extension file.");
  if (buffer.readUInt32LE(4) !== 3) throw new Error("Only current (CRX3) Chrome extension files are supported.");
  const headerLength = buffer.readUInt32LE(8);
  if (12 + headerLength > buffer.length) throw new Error("Broken extension file.");
  const header = readFields(buffer.subarray(12, 12 + headerLength));
  const zip = buffer.subarray(12 + headerLength);
  const signedHeader = header.find(item => item.field === 10000)?.value;
  const crxId = signedHeader && readFields(signedHeader).find(item => item.field === 1)?.value;
  if (!crxId || crxId.length !== 16) throw new Error("The extension file isn't signed.");
  const id = idFromBytes(crxId);
  if (expectedId && id !== expectedId) throw new Error("The download is a different extension than the one asked for.");
  const signedData = Buffer.concat([SIGNED_DATA_PREFIX, Buffer.alloc(4), signedHeader, zip]);
  signedData.writeUInt32LE(signedHeader.length, SIGNED_DATA_PREFIX.length);
  // Field 2: RSA proofs, field 3: ECDSA proofs; each is { 1: public key (SPKI), 2: signature }.
  for (const proof of header.filter(item => item.field === 2 || item.field === 3)) {
    const parts = readFields(proof.value);
    const publicKey = parts.find(item => item.field === 1)?.value;
    const signature = parts.find(item => item.field === 2)?.value;
    if (!publicKey || !signature || idFromPublicKey(publicKey) !== id) continue;
    let ok = false;
    try {
      ok = verify("sha256", signedData, createPublicKey({ key: publicKey, format: "der", type: "spki" }), signature);
    } catch {
      ok = false;
    }
    if (ok) return { id, zip, publicKey };
  }
  throw new Error("The extension's signature doesn't check out.");
}

// Unpacks into folder/<id>, replacing an older copy only once the new one is complete. Keeps the
// store ID by writing the public key into the manifest, and drops the store's _metadata folder
// (Chromium won't load unpacked extensions with names starting with "_", except _locales).
export async function unpackCrx({ id, zip, publicKey }, folder, { run, tar }) {
  const target = join(folder, id);
  const staging = join(folder, `${id}.new`);
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  const zipFile = join(folder, `${id}.zip`);
  await writeFile(zipFile, zip);
  try {
    await run(tar, ["-xf", zipFile, "-C", staging]);
  } finally {
    await rm(zipFile, { force: true });
  }
  for (const name of await readdir(staging)) {
    if (name.startsWith("_") && name !== "_locales") await rm(join(staging, name), { recursive: true, force: true });
  }
  const manifestPath = join(staging, "manifest.json");
  if (!existsSync(manifestPath)) throw new Error("The extension has no manifest.");
  const manifest = JSON.parse((await readFile(manifestPath, "utf8")).replace(/^﻿/u, ""));
  if (![2, 3].includes(manifest.manifest_version)) throw new Error("Unsupported extension manifest.");
  manifest.key = publicKey.toString("base64");
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  await rm(target, { recursive: true, force: true });
  await rename(staging, target);
  return { id, path: target, manifest };
}
