import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SIGNING_KEY_ENV, manifestFor, parseArguments, signUpdate } from './sign-update.mjs';
import { installerFileName } from './build-installer.mjs';
import { MANIFEST_NAME, SIGNATURE_NAME, verifyManifest } from '../fox/release-update.mjs';

// A throwaway key pair per run: the real release key never comes near a test.
function keyPair(type = 'ed25519') {
  const { publicKey, privateKey } = generateKeyPairSync(type, type === 'rsa' ? { modulusLength: 2048 } : undefined);
  return { publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), pem: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}
const KEY = keyPair();
const SETUP = Buffer.from('MZ pretend installer '.repeat(300));

async function release(t, version = '0.4.0') {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'squelch-sign-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, installerFileName(version)), SETUP);
  return dir;
}
const written = (dir) => [MANIFEST_NAME, SIGNATURE_NAME].filter((name) => existsSync(path.join(dir, name)));

test('writes a manifest and signature that an installed Squelch accepts', async (t) => {
  const dir = await release(t);
  const result = await signUpdate({ dir, version: '0.4.0', privateKeyPem: KEY.pem, publicKey: KEY.publicKey, released: '2026-12-11T00:00:00.000Z' });
  assert.equal(result.manifest, path.join(dir, 'squelch-update.json'));
  assert.equal(result.signature, path.join(dir, 'squelch-update.json.sig'));
  const manifestBytes = await readFile(result.manifest);
  assert.deepEqual(JSON.parse(manifestBytes.toString('utf8')), {
    schema: 1, product: 'squelch-browser', version: '0.4.0', released: '2026-12-11T00:00:00.000Z',
    setup: { name: 'Squelch-Browser-Setup-0.4.0.exe', size: SETUP.length, sha256: createHash('sha256').update(SETUP).digest('hex') },
  });
  const signature = await readFile(result.signature, 'utf8');
  const accepted = verifyManifest({ manifestBytes, signature, publicKey: KEY.publicKey, tagVersion: 'v0.4.0', currentVersion: '0.3.0' });
  assert.equal(accepted.version, '0.4.0');
  assert.deepEqual(manifestFor({ version: '1.0.0', size: 1, sha256: 'a', released: 'now' }).setup.name, 'Squelch-Browser-Setup-1.0.0.exe');
});

test('a key that is not the one compiled into the app fails, and nothing is written', async (t) => {
  const dir = await release(t);
  // No test key supplied: the check is against fox/update-key.mjs, which this throwaway key is not.
  await assert.rejects(signUpdate({ dir, version: '0.4.0', privateKeyPem: KEY.pem }), /does not verify against the public key in fox\/update-key\.mjs/u);
  await assert.rejects(signUpdate({ dir, version: '0.4.0', privateKeyPem: KEY.pem, publicKey: keyPair().publicKey }), /does not verify/u);
  assert.deepEqual(written(dir), []);
});

test('a missing, unreadable or wrong kind of key fails without echoing it', async (t) => {
  const dir = await release(t);
  for (const privateKeyPem of [undefined, '', '   ']) {
    await assert.rejects(signUpdate({ dir, version: '0.4.0', privateKeyPem, publicKey: KEY.publicKey }), /signing key is missing: set SQUELCH_UPDATE_SIGNING_KEY/u);
  }
  await assert.rejects(signUpdate({ dir, version: '0.4.0', privateKeyPem: 'not a key SECRET', publicKey: KEY.publicKey }), (error) => /not a readable private key/u.test(error.message) && !error.message.includes('SECRET'));
  await assert.rejects(signUpdate({ dir, version: '0.4.0', privateKeyPem: keyPair('rsa').pem, publicKey: KEY.publicKey }), /not an Ed25519 key/u);
  assert.deepEqual(written(dir), []);
});

test('a missing installer or a bad version fails', async (t) => {
  const dir = await release(t);
  await assert.rejects(signUpdate({ dir, version: '0.5.0', privateKeyPem: KEY.pem, publicKey: KEY.publicKey }), /Squelch-Browser-Setup-0\.5\.0\.exe is not in/u);
  for (const version of ['v0.4.0', 'latest', '', undefined]) {
    await assert.rejects(signUpdate({ dir, version, privateKeyPem: KEY.pem, publicKey: KEY.publicKey }), /Not a version/u);
  }
  assert.deepEqual(written(dir), []);
});

test('reads its options', () => {
  assert.deepEqual(parseArguments([]), {});
  assert.deepEqual(parseArguments(['--dir', 'out', '--version', '0.4.0', '--public-key', 'abc']), { dir: path.resolve('out'), version: '0.4.0', publicKey: 'abc' });
  assert.throws(() => parseArguments(['--dir']), /needs a value/u);
  assert.throws(() => parseArguments(['--key', 'x']), /Unknown option/u);
});

test('run as a command: the key comes from the environment, and without it the run fails', async (t) => {
  const dir = await release(t);
  const script = fileURLToPath(new URL('./sign-update.mjs', import.meta.url));
  const run = (env) => new Promise((resolve) => {
    execFile(process.execPath, [script, '--dir', dir, '--version', '0.4.0', '--public-key', KEY.publicKey], { env: { ...process.env, [SIGNING_KEY_ENV]: '', ...env } }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
  });
  const without = await run({});
  assert.equal(without.code, 1);
  assert.match(without.stderr, /signing key is missing/u);
  assert.deepEqual(written(dir), []);
  const signed = await run({ [SIGNING_KEY_ENV]: KEY.pem });
  assert.equal(signed.code, 0, signed.stderr);
  assert.match(signed.stdout, /Wrote squelch-update\.json and squelch-update\.json\.sig for 0\.4\.0/u);
  assert.deepEqual(written(dir), [MANIFEST_NAME, SIGNATURE_NAME]);
});

test('needs nothing from node_modules: the release job signs without npm ci', async () => {
  // The signing job has the key but installs no packages, so a compromised dependency never runs
  // next to it. Every module sign-update.mjs loads, directly or not, must be a Node built-in or a
  // file of this repository.
  const seen = new Set();
  const outside = [];
  const walk = async (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = await readFile(file, 'utf8');
    for (const [, from, dynamic] of source.matchAll(/^\s*(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]/gmu)) {
      const spec = from ?? dynamic;
      if (spec.startsWith('.')) await walk(path.join(path.dirname(file), spec));
      else if (!spec.startsWith('node:')) outside.push(`${path.basename(file)}: ${spec}`);
    }
  };
  await walk(fileURLToPath(new URL('./sign-update.mjs', import.meta.url)));
  assert.ok(seen.size > 1);
  assert.deepEqual(outside, []);
});
