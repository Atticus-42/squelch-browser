import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { fetchList, packageFox } from './package-fox.mjs';

async function createProject(t) {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'fox-package-test-'));
  const electronDirectory = path.join(projectRoot, 'node_modules', 'electron');
  await mkdir(electronDirectory, { recursive: true });
  await writeFile(path.join(electronDirectory, 'package.json'), JSON.stringify({ version: '44.4.5' }));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  return projectRoot;
}

test('forwards the installed Electron version and returns Packager’s exact output path', async (t) => {
  const projectRoot = await createProject(t);
  const expectedPath = path.join(projectRoot, 'dist', 'Squelch Browser-win32-x64');
  let receivedOptions;
  let validatedPath;

  const result = await packageFox({
    projectRoot,
    validate: async (bundlePath) => { validatedPath = bundlePath; },
    packager: async (options) => {
      receivedOptions = options;
      return [expectedPath];
    },
  });

  assert.equal(receivedOptions.electronVersion, '44.4.5');
  assert.equal(receivedOptions.platform, 'win32');
  assert.equal(receivedOptions.arch, 'x64');
  assert.equal(result, expectedPath);
  assert.equal(validatedPath, expectedPath);
});

test('rejects an output path outside the dedicated Squelch bundle directory', async (t) => {
  const projectRoot = await createProject(t);
  let called = false;

  await assert.rejects(
    packageFox({
      projectRoot,
      packager: async () => {
        called = true;
        return [path.join(projectRoot, 'dist', 'unexpected-output')];
      },
    }),
    /unexpected output path/i,
  );
  assert.equal(called, true);
});

test('rejects ambiguous results instead of claiming a successful package', async (t) => {
  const projectRoot = await createProject(t);

  await assert.rejects(
    packageFox({ projectRoot, packager: async () => [] }),
    /exactly one output/i,
  );
});

test('copies the installer scripts next to Squelch Browser.exe', async (t) => {
  const { copyInstaller } = await import('./package-fox.mjs');
  const projectRoot = await createProject(t);
  await mkdir(path.join(projectRoot, 'scripts', 'installer'), { recursive: true });
  await writeFile(path.join(projectRoot, 'scripts', 'installer', 'Install-Fox.ps1'), 'install');
  // The Inno Setup script builds the setup program from the package; it doesn't ship inside it.
  await writeFile(path.join(projectRoot, 'scripts', 'installer', 'squelch.iss'), 'script');
  const output = path.join(projectRoot, 'dist', 'Squelch Browser-win32-x64');
  assert.deepEqual(await copyInstaller(projectRoot, output), [], 'nothing to do before packaging produced the folder');
  await mkdir(output, { recursive: true });
  assert.deepEqual(await copyInstaller(projectRoot, output), ['Install-Fox.ps1']);
  const { readFile } = await import('node:fs/promises');
  assert.equal(await readFile(path.join(output, 'Install-Fox.ps1'), 'utf8'), 'install');
  assert.equal(await readFile(path.join(output, 'squelch.iss'), 'utf8').catch(() => null), null);
});

test('packaging omits build metadata even when build environment values are set', async t => {
const { stat } = await import('node:fs/promises');
const projectRoot = await createProject(t);
const output = path.join(projectRoot, 'dist', 'Squelch Browser-win32-x64');
await mkdir(path.join(projectRoot, 'scripts', 'installer'), { recursive: true });
const values = { FOX_BUILD_COMMIT: 'c'.repeat(40), FOX_BUILD_REPO: 'C:/fixture/source', FOX_BUILD_PREFIX: 'outputs/app' };
const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
Object.assign(process.env, values);
await packageFox({ projectRoot, validate: async () => {}, starterLists: async () => ({ missing: [] }), packager: async () => {
await mkdir(path.join(output, 'resources', 'app', 'fox'), { recursive: true });
return [output];
} });
await assert.rejects(stat(path.join(output, 'resources', 'app', 'fox', 'build-info.json')), { code: 'ENOENT' });
});

test('the DRM edition uses castLabs Widevine Electron and asks for VMP signing', async () => {
  const { castlabsVersionFor, signForWidevine } = await import('./package-fox.mjs');
  const { createFoxPackageOptions, CASTLABS_MIRROR } = await import('./fox-package-config.mjs');
  assert.equal(await castlabsVersionFor('44.4.5', ['v44.0.0+wvcus', 'v44.1.0+wvcus', 'v45.0.0-alpha.3+wvcus', 'v43.5.0+wvcus']), '44.1.0+wvcus');
  await assert.rejects(castlabsVersionFor('46.0.0', ['v44.1.0+wvcus']), /no Widevine build of Electron 46/);
  const options = createFoxPackageOptions({ projectRoot: path.resolve('p'), electronVersion: '44.1.0+wvcus', drm: true });
  assert.deepEqual(options.download, { mirrorOptions: { mirror: CASTLABS_MIRROR, customDir: 'v{{ version }}' } });
  assert.equal(createFoxPackageOptions({ projectRoot: path.resolve('p'), electronVersion: '44.4.5' }).download, undefined);

  const calls = [];
  assert.deepEqual(signForWidevine('C:/out', (command, args) => { calls.push([command, ...args]); return ''; }), { signed: true });
  assert.deepEqual(calls[0], ['python', '-m', 'castlabs_evs.vmp', 'sign-pkg', 'C:/out']);
  const missing = signForWidevine('C:/out', () => { throw Object.assign(new Error('x'), { stderr: 'No module named castlabs_evs' }); });
  assert.deepEqual(missing, { signed: false, reason: 'castLabs EVS is not installed' });
  const notLoggedIn = signForWidevine('C:/out', () => { throw Object.assign(new Error('x'), { stderr: 'Error: account not configured\nmore' }); });
  assert.equal(notLoggedIn.signed, false);
  assert.match(notLoggedIn.reason, /account not configured/);
});

test("VMP signing that hangs is stopped and reported, not waited on", async () => {
  const { signForWidevine, SIGN_TIMEOUT_MS } = await import("./package-fox.mjs");
  assert.ok(SIGN_TIMEOUT_MS > 0 && SIGN_TIMEOUT_MS <= 5 * 60 * 1000);
  const result = signForWidevine("C:/out", () => { throw Object.assign(new Error("spawnSync python ETIMEDOUT"), { code: "ETIMEDOUT" }); });
  assert.equal(result.signed, false);
  assert.match(result.reason, /too long/);
});

test('puts a starter copy of every ad list into the package, and says so when one is missing', async (t) => {
  const { addStarterLists } = await import('./package-fox.mjs');
  const { ANNOYANCE_LISTS, COOKIE_LISTS, FILTER_LISTS } = await import('../fox/content-blocker.mjs');
  const projectRoot = await createProject(t);
  const output = path.join(projectRoot, 'dist', 'Squelch Browser-win32-x64');
  const text = '[Adblock Plus 2.0]\n||ads.example^\n';
  const all = [...FILTER_LISTS, ...COOKIE_LISTS, ...ANNOYANCE_LISTS].map((list) => list.name);
  assert.deepEqual(await addStarterLists(output, { fetchImpl: async () => ({ ok: true, text: async () => text }) }), { added: [], missing: [] }, 'nothing to do before packaging produced the folder');
  await mkdir(path.join(output, 'resources', 'app', 'fox'), { recursive: true });
  const good = await addStarterLists(output, { fetchImpl: async () => ({ ok: true, text: async () => text }) });
  assert.deepEqual(good, { added: all, missing: [] });
  assert.equal(await readFile(path.join(output, 'resources', 'app', 'fox', 'filter-lists', 'easylist.txt'), 'utf8'), text);
  await rm(path.join(output, 'resources', 'app', 'fox', 'filter-lists'), { recursive: true });
  const part = await addStarterLists(output, { required: false, fetchImpl: async (url) => { if (url.includes('easyprivacy')) throw new Error('offline'); return { ok: true, text: async () => text }; } });
  assert.deepEqual(part.missing, ['easyprivacy']);
  const split = '! Title: uBlock filters\n||ads.example^\n!#include filters-2026.txt\n';
  const noPart = { required: false, fetchImpl: async (url) => (url.endsWith('filters-2026.txt') ? { ok: false } : { ok: true, text: async () => (url.endsWith('/filters.txt') ? split : text) }) };
  assert.deepEqual((await addStarterLists(output, noPart)).missing, ['ublock-filters+filters-2026'], 'a part of a list counts too');
  await assert.rejects(addStarterLists(output, { ...noPart, required: true }), /ublock-filters\+filters-2026/u);
  await assert.rejects(addStarterLists(output, { required: true, fetchImpl: async () => { throw new Error('offline'); } }), /without these ad lists/u, 'a release never ships without them');
});

test("the lists are fetched even when their server compresses and closes the connection (Node's own fetch crashes there)", async () => {
  const text = randomBytes(300_000).toString("hex");
  const server = createServer((request, response) => {
    assert.equal(request.headers["accept-encoding"], "identity");
    const zip = /gzip/u.test(request.headers["accept-encoding"] ?? "");
    const body = zip ? gzipSync(text) : Buffer.from(text);
    response.writeHead(200, { Connection: "close", "Content-Length": body.length, ...(zip ? { "Content-Encoding": "gzip" } : {}) });
    response.end(body);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetchList(`http://127.0.0.1:${server.address().port}/list.txt`, { signal: AbortSignal.timeout(5000) });
    assert.equal(await response.text() === text, true);
  } finally {
    server.close();
  }
});
