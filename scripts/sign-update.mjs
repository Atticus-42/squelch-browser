// Signs a release for Squelch's own updater (fox/release-update.mjs). Run after build-installer.mjs:
//   dist/release/squelch-update.json      which version this is, and the installer's name, size and SHA-256
//   dist/release/squelch-update.json.sig  an Ed25519 signature (base64) over that file's exact bytes
// Usage: node scripts/sign-update.mjs [--dir <folder>] [--version <x.y.z>] [--public-key <base64>]
// The private key (PKCS8 PEM) comes from the environment variable SQUELCH_UPDATE_SIGNING_KEY and is
// never written anywhere. Before anything is written, the result is checked exactly as an installed
// Squelch will check it, against the public key compiled into the app (fox/update-key.mjs): a wrong
// or missing key fails the release instead of publishing an update nobody can install.
// --public-key checks against another key instead; it exists for tests with a throwaway key pair.
import { createPrivateKey, sign } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installerFileName, sha256File } from './build-installer.mjs';
import { parseVersion } from '../fox/release-check.mjs';
import { MANIFEST_NAME, SIGNATURE_NAME, verifyManifest } from '../fox/release-update.mjs';
import { UPDATE_PUBLIC_KEY } from '../fox/update-key.mjs';

export const SIGNING_KEY_ENV = 'SQUELCH_UPDATE_SIGNING_KEY';

export function manifestFor({ version, size, sha256, released }) {
  return { schema: 1, product: 'squelch-browser', version, released, setup: { name: installerFileName(version), size, sha256 } };
}

function privateKeyFrom(pem) {
  if (!String(pem ?? '').trim()) throw new Error(`The signing key is missing: set ${SIGNING_KEY_ENV} to the release key (PKCS8 PEM).`);
  let key;
  try {
    key = createPrivateKey(String(pem).replace(/\r\n/gu, '\n').trim());
  } catch {
    // The reason is left out on purpose: nothing about the key belongs in a build log.
    throw new Error(`${SIGNING_KEY_ENV} is not a readable private key (PKCS8 PEM expected).`);
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error(`${SIGNING_KEY_ENV} is not an Ed25519 key.`);
  return key;
}

export async function signUpdate({ dir, version, privateKeyPem, publicKey = UPDATE_PUBLIC_KEY, released = new Date().toISOString() }) {
  if (!parseVersion(version) || String(version).startsWith('v')) throw new Error(`Not a version: ${version}`);
  const key = privateKeyFrom(privateKeyPem);
  const name = installerFileName(version);
  const installer = path.join(dir, name);
  const info = await stat(installer).catch(() => null);
  if (!info?.isFile()) throw new Error(`${name} is not in ${dir}. Run node scripts/build-installer.mjs first.`);
  const manifestBytes = Buffer.from(`${JSON.stringify(manifestFor({ version, size: info.size, sha256: await sha256File(installer), released }))}\n`);
  const signature = sign(null, manifestBytes, key).toString('base64');
  // The same check an installed Squelch runs ("0.0.0-0" is older than every version, so only the
  // newer-than-this-copy rule is out of the way). It fails when the key is not the one compiled
  // into the app, and when the installer breaks one of the updater's limits.
  try {
    verifyManifest({ manifestBytes, signature, publicKey, tagVersion: version, currentVersion: '0.0.0-0' });
  } catch (error) {
    throw new Error(error.code === 'signature'
      ? `The signature does not verify against the public key in fox/update-key.mjs: ${SIGNING_KEY_ENV} is not the matching private key.`
      : `Squelch would refuse this update: ${error.message}`);
  }
  const manifest = path.join(dir, MANIFEST_NAME);
  const signatureFile = path.join(dir, SIGNATURE_NAME);
  await writeFile(manifest, manifestBytes);
  await writeFile(signatureFile, `${signature}\n`);
  return { manifest, signature: signatureFile };
}

export function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    const value = () => {
      const next = argv[++index];
      if (!next) throw new Error(`${argument} needs a value.`);
      return next;
    };
    if (argument === '--dir') options.dir = path.resolve(value());
    else if (argument === '--version') options.version = value();
    else if (argument === '--public-key') options.publicKey = value();
    else throw new Error(`Unknown option ${argument}.`);
  }
  return options;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  try {
    const options = parseArguments(process.argv.slice(2));
    const version = options.version ?? JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8')).version;
    const written = await signUpdate({ dir: path.join(projectRoot, 'dist', 'release'), ...options, version, privateKeyPem: process.env[SIGNING_KEY_ENV] });
    process.stdout.write(`Wrote ${path.basename(written.manifest)} and ${path.basename(written.signature)} for ${version} in ${path.dirname(written.manifest)}\n`);
  } catch (error) {
    process.stderr.write(`Signing the update failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
