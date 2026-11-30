import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createFoxPackageOptions } from './fox-package-config.mjs';

const projectRoot = path.resolve('fixture-project');

test('targets the locked Windows x64 Electron runtime and exact Squelch output folder', () => {
  const options = createFoxPackageOptions({ projectRoot, electronVersion: '44.4.5' });

  assert.equal(options.dir, projectRoot);
  assert.equal(options.name, 'Squelch Browser');
  assert.equal(options.platform, 'win32');
  assert.equal(options.arch, 'x64');
  assert.equal(options.electronVersion, '44.4.5');
  assert.equal(options.asar, false);
  assert.equal(options.icon, path.join(projectRoot, 'fox', 'assets', 'squelch.ico'));
  assert.equal(options.out, path.join(projectRoot, 'dist'));
  assert.equal(options.overwrite, true);
  assert.equal(options.prune, false);
});

test('retains public runtime and licenses while excluding source metadata', () => {
const { ignore } = createFoxPackageOptions({ projectRoot, electronVersion: '44.4.5' });
const shouldIgnore = relativePath => ignore.some(pattern => pattern.test(relativePath));
for (const retained of ['/fox/main.mjs', '/fox/ui/index.html', '/LICENSE', '/THIRD-PARTY-NOTICES.md', '/package.json', '/node_modules/electron-chrome-extensions/dist/esm/index.mjs', '/node_modules/debug/src/node.js', '/node_modules/ms/index.js', '/node_modules/tldts/dist/cjs/index.js', '/node_modules/tldts-core/dist/cjs/index.js']) {
assert.equal(shouldIgnore(retained), false, retained);
}
for (const excluded of ['/extension/content-script.js', '/fox/build-info.json', '/fox/test/main.test.mjs', '/fox/e2e/harness.cjs', '/scripts/package-fox.mjs', '/docs/design.md', '/.env', '/.env.local', '/README.md', '/.gitignore', '/node_modules/openai/index.js', '/node_modules/electron/index.js', '/node_modules/jsdom/lib/api.js', '/node_modules/electron-chrome-extensions/dist/types/index.d.ts']) {
assert.equal(shouldIgnore(excluded), true, excluded);
}
});

test('every package the browser imports ships in the packaged app', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const { RUNTIME_MODULES } = await import('./fox-package-config.mjs');
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, '$1')), '..', 'fox');
  const files = (await readdir(root, { recursive: true }))
    .filter(name => /\.(?:mjs|cjs|js)$/u.test(name) && !/(?:^|[\\/])(?:test|e2e|vendor|ui)(?:[\\/]|$)/u.test(name));
  const missing = new Set();
  for (const name of files) {
    const source = await readFile(path.join(root, name), 'utf8');
    for (const match of source.matchAll(/(?:\bfrom\s+|\bimport\(\s*|\brequire\(\s*)["']([^"'.][^"']*)["']/gu)) {
      const specifier = match[1];
      if (specifier.startsWith('node:') || specifier === 'electron') continue;
      const pkg = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];
      if (!RUNTIME_MODULES.includes(pkg)) missing.add(`${pkg} (${name})`);
    }
  }
  assert.deepEqual([...missing], [], 'add these to RUNTIME_MODULES so the installed browser can load them');
});
