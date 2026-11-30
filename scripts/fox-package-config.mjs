import path from 'node:path';

// Runtime packages Squelch loads (Chrome extension support, and the Public Suffix List for telling
// sites apart); every other dependency stays out.
export const RUNTIME_MODULES = ['electron-chrome-extensions', 'debug', 'ms', 'tldts', 'tldts-core'];
const runtimeModule = `(?:${RUNTIME_MODULES.join('|')})(?:\/|$)`;

const ignoredRuntimeOnlyFiles = [
  /^\/(?!fox(?:\/|$)|node_modules(?:\/|$)|package\.json$|LICENSE$|THIRD-PARTY-NOTICES\.md$)/i,
  /\/(?:scripts|docs|test|tests)(?:\/|$)/i,
  /\/build-info\.json$/i,
  /\/fox\/(?:test|e2e)(?:\/|$)/i,
  new RegExp(`^\/node_modules\/(?!${runtimeModule})`, 'i'),
  /^\/node_modules\/.*(?:\.d\.ts|\.map|CHANGELOG\.md)$/i,
  /(^|\/)\.env(?:\.[^/]*)?$/i,
  /\/README(?:\.[^/]*)?$/i,
  /\/questions\.json$/i,
];

// The DRM (Widevine) edition uses castLabs' build of Electron, downloaded from their GitHub
// releases (checked against their SHASUMS256.txt like any Electron download).
export const CASTLABS_MIRROR = 'https://github.com/castlabs/electron-releases/releases/download/';

export function createFoxPackageOptions({ projectRoot, electronVersion, drm = false }) {
  if (!projectRoot || !electronVersion) {
    throw new TypeError('projectRoot and electronVersion are required to package Squelch.');
  }

  const resolvedRoot = path.resolve(projectRoot);

  return {
    dir: resolvedRoot,
    name: 'Squelch Browser',
    platform: 'win32',
    arch: 'x64',
    electronVersion,
    asar: false,
    icon: path.join(resolvedRoot, 'fox', 'assets', 'squelch.ico'),
    out: path.join(resolvedRoot, 'dist'),
    overwrite: true,
    // The ignore list picks the runtime modules; Packager's pruner would keep empty folders
    prune: false,
    ignore: ignoredRuntimeOnlyFiles,
    ...(drm ? { download: { mirrorOptions: { mirror: CASTLABS_MIRROR, customDir: 'v{{ version }}' } } } : {}),
  };
}
