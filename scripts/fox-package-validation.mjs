import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';

const requiredFiles = [
  'Squelch Browser.exe',
  'Install Squelch Browser.cmd',
  'Install-Fox.ps1',
  'Uninstall-Fox.ps1',
  path.join('resources', 'app', 'fox', 'main.mjs'),
  path.join('resources', 'app', 'fox', 'ui', 'index.html'),
  path.join('resources', 'app', 'fox', 'ui', 'newtab.html'),
  path.join('resources', 'app', 'fox', 'ui', 'reader.html'),
  path.join('resources', 'app', 'fox', 'ui', 'error.html'),
  path.join('resources', 'app', 'fox', 'ui', 'downloads.html'),
  path.join('resources', 'app', 'fox', 'ui', 'bookmarks.html'),
  path.join('resources', 'app', 'fox', 'ui', 'history.html'),
  path.join('resources', 'app', 'fox', 'ui', 'theme.css'),
  path.join('resources', 'app', 'fox', 'preload-logins.cjs'),
  path.join('resources', 'app', 'fox', 'preload-translate.cjs'),
  path.join('resources', 'app', 'fox', 'preload-gpc.cjs'),
  path.join('resources', 'app', 'fox', 'vendor', 'bergamot', 'worker', 'bergamot-translator-worker.wasm'),
  path.join('resources', 'app', 'fox', 'vendor', 'readability', 'Readability.js'),
  path.join('resources', 'app', 'fox', 'ad-engine-worker.mjs'),
  path.join('resources', 'app', 'fox', 'vendor', 'adblocker', 'adblocker.mjs'),
  path.join('resources', 'app', 'fox', 'vendor', 'adblocker', 'NOTICE.txt'),
  path.join('resources', 'app', 'fox', 'vendor', 'adblocker', 'LICENSE-MPL-2.0.txt'),
  path.join('resources', 'app', 'fox', 'vendor', 'pdfjs', 'web', 'viewer.html'),
  path.join('resources', 'app', 'fox', 'vendor', 'pdfjs', 'web', 'fox-pdf.js'),
  path.join('resources', 'app', 'fox', 'vendor', 'pdfjs', 'web', 'fox-pagetools.mjs'),
  path.join('resources', 'app', 'fox', 'vendor', 'pdfjs', 'web', 'fox-pagetools.css'),
  path.join('resources', 'app', 'fox', 'vendor', 'pdfjs', 'web', 'fox-page-ops.mjs'),
  path.join('resources', 'app', 'fox', 'vendor', 'pdf-lib', 'pdf-lib.esm.min.js'),
  path.join('resources', 'app', 'fox', 'vendor', 'pdf-lib', 'LICENSE'),
  path.join('resources', 'app', 'fox', 'vendor', 'pdfjs', 'build', 'pdf.worker.mjs'),
  path.join('resources', 'app', 'fox', 'assets', 'squelch-bolt.svg'),
  path.join('resources', 'app', 'fox', 'assets', 'squelch.svg'),
  path.join('resources', 'app', 'fox', 'assets', 'squelch-app.png'),
  path.join('resources', 'app', 'fox', 'assets', 'squelch.ico'),
  path.join('resources', 'app', 'LICENSE'),
  path.join('resources', 'app', 'THIRD-PARTY-NOTICES.md'),
  path.join('resources', 'app', 'node_modules', 'electron-chrome-extensions', 'dist', 'esm', 'index.mjs'),
  path.join('resources', 'app', 'node_modules', 'electron-chrome-extensions', 'dist', 'chrome-extension-api.preload.js'),
  path.join('resources', 'app', 'node_modules', 'electron-chrome-extensions', 'LICENSE-GPL'),
  path.join('resources', 'app', 'node_modules', 'debug', 'package.json'),
  path.join('resources', 'app', 'node_modules', 'ms', 'package.json'),
  path.join('resources', 'app', 'node_modules', 'tldts', 'dist', 'cjs', 'index.js'),
  path.join('resources', 'app', 'node_modules', 'tldts-core', 'dist', 'cjs', 'index.js'),
];

const forbiddenPath = /(?:^|\/)(?:extension|scripts|docs|test|tests)(?:\/|$)|(?:^|\/)node_modules\/(?!(?:electron-chrome-extensions|debug|ms|tldts|tldts-core)(?:\/|$))|(?:^|\/)\.env(?:\.[^/]*)?$|(?:^|\/)(?:README(?:\.[^/]*)?|build-info\.json)$|(?:^|\/)[^/]*\.test\.[^/]+$/i;

async function assertFile(bundlePath, relativePath) {
  const fullPath = path.join(bundlePath, relativePath);
  let info;
  try {
    info = await lstat(fullPath);
  } catch {
    throw new Error(`Squelch package is missing required file: ${relativePath}`);
  }
  if (!info.isFile()) {
    throw new Error(`Squelch package required path is not a regular file: ${relativePath}`);
  }
}

async function inspectTree(bundlePath, currentDirectory = bundlePath) {
  const entries = await readdir(currentDirectory, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(currentDirectory, entry.name);
    const relativePath = path.relative(bundlePath, fullPath).split(path.sep).join('/');
    if (entry.isSymbolicLink()) {
      throw new Error(`Squelch package must not contain symbolic links: ${relativePath}`);
    }
    if (forbiddenPath.test(relativePath)) {
      throw new Error(`Squelch package contains forbidden content: ${relativePath}`);
    }
    if (entry.isDirectory()) await inspectTree(bundlePath, fullPath);
  }
}

export async function validateFoxPackage(bundlePath) {
  const resolvedBundlePath = path.resolve(bundlePath);
  if (
    path.basename(resolvedBundlePath) !== 'Squelch Browser-win32-x64' ||
    path.basename(path.dirname(resolvedBundlePath)) !== 'dist'
  ) {
    throw new Error('Expected the dedicated dist/Squelch Browser-win32-x64 package folder.');
  }

  let rootInfo;
  try {
    rootInfo = await lstat(resolvedBundlePath);
  } catch {
    throw new Error(`Squelch package folder does not exist: ${resolvedBundlePath}`);
  }
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error('Squelch package path must be a real directory, not a link.');
  }

  for (const relativePath of requiredFiles) await assertFile(resolvedBundlePath, relativePath);
  await inspectTree(resolvedBundlePath);
  return { ok: true };
}
