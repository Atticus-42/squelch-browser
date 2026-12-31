import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateFoxPackage } from './fox-package-validation.mjs';

async function createBundle(t) {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'fox-package-validation-'));
  const bundlePath = path.join(tempRoot, 'dist', 'Squelch Browser-win32-x64');
  const appRoot = path.join(bundlePath, 'resources', 'app');
  await mkdir(path.join(appRoot, 'fox', 'ui'), { recursive: true });
  await mkdir(path.join(appRoot, 'fox', 'assets'), { recursive: true });
  await writeFile(path.join(bundlePath, 'Squelch Browser.exe'), 'fixture');
  for (const file of ['Install Squelch Browser.cmd', 'Install-Fox.ps1', 'Uninstall-Fox.ps1']) await writeFile(path.join(bundlePath, file), '');
  await writeFile(path.join(appRoot, 'fox', 'main.mjs'), '');
  await writeFile(path.join(appRoot, 'fox', 'ui', 'index.html'), '');
  await writeFile(path.join(appRoot, 'fox', 'ui', 'newtab.html'), '');
  await writeFile(path.join(appRoot, 'fox', 'ui', 'reader.html'), '');
  await writeFile(path.join(appRoot, 'fox', 'ui', 'error.html'), '');
  await writeFile(path.join(appRoot, 'fox', 'ui', 'downloads.html'), '');
  await writeFile(path.join(appRoot, 'fox', 'ui', 'bookmarks.html'), '');
  await writeFile(path.join(appRoot, 'fox', 'ui', 'history.html'), '');
  await writeFile(path.join(appRoot, 'fox', 'ui', 'theme.css'), '');
  await writeFile(path.join(appRoot, 'fox', 'preload-logins.cjs'), '');
  await writeFile(path.join(appRoot, 'fox', 'preload-translate.cjs'), '');
  await writeFile(path.join(appRoot, 'fox', 'preload-gpc.cjs'), '');
  await mkdir(path.join(appRoot, 'fox', 'vendor', 'bergamot', 'worker'), { recursive: true });
  await writeFile(path.join(appRoot, 'fox', 'vendor', 'bergamot', 'worker', 'bergamot-translator-worker.wasm'), '');
  await mkdir(path.join(appRoot, 'fox', 'vendor', 'readability'), { recursive: true });
  await writeFile(path.join(appRoot, 'fox', 'vendor', 'readability', 'Readability.js'), '');
  await writeFile(path.join(appRoot, 'fox', 'ad-engine-worker.mjs'), '');
  await mkdir(path.join(appRoot, 'fox', 'vendor', 'adblocker'), { recursive: true });
  for (const file of ['adblocker.mjs', 'NOTICE.txt', 'LICENSE-MPL-2.0.txt']) await writeFile(path.join(appRoot, 'fox', 'vendor', 'adblocker', file), '');
  await mkdir(path.join(appRoot, 'fox', 'vendor', 'pdfjs', 'web'), { recursive: true });
  await mkdir(path.join(appRoot, 'fox', 'vendor', 'pdfjs', 'build'), { recursive: true });
  for (const file of ['web/viewer.html', 'web/fox-pdf.js', 'web/fox-pagetools.mjs', 'web/fox-pagetools.css', 'web/fox-page-ops.mjs', 'build/pdf.worker.mjs']) await writeFile(path.join(appRoot, 'fox', 'vendor', 'pdfjs', ...file.split('/')), '');
  await mkdir(path.join(appRoot, 'fox', 'vendor', 'pdf-lib'), { recursive: true });
  for (const file of ['pdf-lib.esm.min.js', 'LICENSE']) await writeFile(path.join(appRoot, 'fox', 'vendor', 'pdf-lib', file), '');
  for (const asset of ['squelch-bolt.svg', 'squelch.svg', 'squelch-app.png', 'squelch.ico']) await writeFile(path.join(appRoot, 'fox', 'assets', asset), '');
for (const file of ['LICENSE', 'THIRD-PARTY-NOTICES.md']) await writeFile(path.join(appRoot, file), '');
  const modules = path.join(appRoot, 'node_modules');
  await mkdir(path.join(modules, 'electron-chrome-extensions', 'dist', 'esm'), { recursive: true });
  await writeFile(path.join(modules, 'electron-chrome-extensions', 'dist', 'esm', 'index.mjs'), '');
  await writeFile(path.join(modules, 'electron-chrome-extensions', 'dist', 'chrome-extension-api.preload.js'), '');
  await writeFile(path.join(modules, 'electron-chrome-extensions', 'LICENSE-GPL'), '');
  for (const name of ['debug', 'ms']) {
    await mkdir(path.join(modules, name), { recursive: true });
    await writeFile(path.join(modules, name, 'package.json'), '{}');
  }
  for (const name of ['tldts', 'tldts-core']) {
    await mkdir(path.join(modules, name, 'dist', 'cjs'), { recursive: true });
    await writeFile(path.join(modules, name, 'dist', 'cjs', 'index.js'), '');
  }
  t.after(() => rm(tempRoot, { recursive: true, force: true }));
  return { bundlePath, appRoot };
}

test('accepts a complete portable Squelch bundle', async (t) => {
  const { bundlePath } = await createBundle(t);
  assert.deepEqual(await validateFoxPackage(bundlePath), { ok: true });
});

test('rejects a missing executable or required runtime asset', async (t) => {
  const { bundlePath } = await createBundle(t);
  await rm(path.join(bundlePath, 'Squelch Browser.exe'));
  await assert.rejects(validateFoxPackage(bundlePath), /Squelch Browser\.exe/i);

  await writeFile(path.join(bundlePath, 'Squelch Browser.exe'), 'fixture');
await rm(path.join(bundlePath, 'resources', 'app', 'LICENSE'));
await assert.rejects(validateFoxPackage(bundlePath), /LICENSE/i);
await writeFile(path.join(bundlePath, 'resources', 'app', 'LICENSE'), '');
await rm(path.join(bundlePath, 'resources', 'app', 'THIRD-PARTY-NOTICES.md'));
await assert.rejects(validateFoxPackage(bundlePath), /THIRD-PARTY-NOTICES/i);
await writeFile(path.join(bundlePath, 'resources', 'app', 'THIRD-PARTY-NOTICES.md'), '');
  await rm(path.join(bundlePath, 'resources', 'app', 'fox', 'assets', 'squelch.svg'));
  await assert.rejects(validateFoxPackage(bundlePath), /squelch\.svg/i);
});

test('rejects dotenv files and test fixtures', async t => {
const { bundlePath, appRoot } = await createBundle(t);
await mkdir(path.join(appRoot, 'fox', 'test'), { recursive: true });
await writeFile(path.join(appRoot, '.env.local'), 'secret');
await writeFile(path.join(appRoot, 'fox', 'test', 'fixture.json'), '{}');
await assert.rejects(validateFoxPackage(bundlePath), /forbidden.*\.env|\.env.*forbidden/i);
});

test('rejects source extension content', async t => {
const { bundlePath, appRoot } = await createBundle(t);
await mkdir(path.join(appRoot, 'extension'), { recursive: true });
await writeFile(path.join(appRoot, 'extension', 'content-script.js'), '');
await assert.rejects(validateFoxPackage(bundlePath), /forbidden.*extension/i);
});
test('rejects stray repository tests', async t => {
const { bundlePath, appRoot } = await createBundle(t);
await writeFile(path.join(appRoot, 'launcher.test.mjs'), '');
await assert.rejects(validateFoxPackage(bundlePath), /forbidden.*launcher\.test\.mjs/i);
});
test('rejects local build metadata', async t => {
const { bundlePath, appRoot } = await createBundle(t);
await writeFile(path.join(appRoot, 'fox', 'build-info.json'), '{}');
await assert.rejects(validateFoxPackage(bundlePath), /forbidden.*build-info/i);
});

test('rejects paths that are not the dedicated Squelch package output', async (t) => {
  const { bundlePath } = await createBundle(t);
  await assert.rejects(validateFoxPackage(path.dirname(bundlePath)), /expected.*Squelch Browser-win32-x64/i);
});

test('allows only the runtime modules Squelch loads', async (t) => {
  const { bundlePath, appRoot } = await createBundle(t);
  assert.deepEqual(await validateFoxPackage(bundlePath), { ok: true });
  await mkdir(path.join(appRoot, 'node_modules', 'openai'), { recursive: true });
  await writeFile(path.join(appRoot, 'node_modules', 'openai', 'index.js'), '');
  await assert.rejects(validateFoxPackage(bundlePath), /forbidden.*node_modules\/openai/i);
});
