import { execFileSync } from 'node:child_process';
import { cp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';
import { createFoxPackageOptions } from './fox-package-config.mjs';
import { ANNOYANCE_LISTS, COOKIE_LISTS, FILTER_LISTS, createFilterListStore } from '../fox/content-blocker.mjs';
import { availableElectronVersions, stableVersions } from '../fox/electron-updates.mjs';
import { validateFoxPackage } from './fox-package-validation.mjs';

// Puts the per-user installer scripts next to Squelch Browser.exe in the packaged folder. The Inno
// Setup script (squelch.iss) builds the separate setup program from this folder and isn't part of it.
export async function copyInstaller(projectRoot, outputPath) {
  const source = path.join(projectRoot, 'scripts', 'installer');
  const outputExists = await stat(outputPath).then((info) => info.isDirectory(), () => false);
  if (!outputExists) return [];
  const files = (await readdir(source)).filter((file) => !/\.iss$/iu.test(file));
  for (const file of files) await cp(path.join(source, file), path.join(outputPath, file));
  return files;
}

// Asks for the lists uncompressed: Node's own fetch crashes the whole process (assert(!this.paused)) when a
// server compresses a big file and then closes the connection, as easylist.to does. Squelch itself downloads
// through Chromium, which has no such trouble.
export const fetchList = (url, options = {}) => fetch(url, { ...options, headers: { ...options.headers, 'Accept-Encoding': 'identity' } });

// Packs today's ad lists with Squelch (fox/content-blocker.mjs reads them until it has downloaded its own).
// Without a connection a package for yourself is still good: it just starts without the missing lists. A
// release (SQUELCH_REQUIRE_LISTS=1 in release.yml) stops instead.
export async function addStarterLists(outputPath, { fetchImpl = fetchList, required = process.env.SQUELCH_REQUIRE_LISTS === '1' } = {}) {
  const foxFolder = path.join(outputPath, 'resources', 'app', 'fox');
  if (!await stat(foxFolder).then((info) => info.isDirectory(), () => false)) return { added: [], missing: [] };
  const directory = path.join(foxFolder, 'filter-lists');
  const lists = [...FILTER_LISTS, ...COOKIE_LISTS, ...ANNOYANCE_LISTS];
  await createFilterListStore({ directory, lists, fetchImpl }).update({ force: true });
  const saved = new Set(await readdir(directory));
  const has = (list) => saved.has(`${list.name}.txt`);
  const missing = lists.filter((list) => !has(list)).map((list) => list.name);
  if (required && missing.length) throw new Error(`Packed without these ad lists: ${missing.join(', ')}`);
  return { added: lists.filter(has).map((list) => list.name), missing };
}

// Which commit this build came from and where its git checkout lives, so the installed Squelch can

// castLabs' newest Widevine build in the same Electron major as the development copy.
export async function castlabsVersionFor(electronVersion, list = null) {
  const major = String(electronVersion).split('.')[0];
  const versions = stableVersions(list ?? await availableElectronVersions({ drm: true })).filter((version) => version.split('.')[0] === major);
  if (!versions.length) throw new Error(`castLabs has no Widevine build of Electron ${major} yet.`);
  return `${versions.at(-1)}+wvcus`;
}

// Widevine's "verified media path" signature, which Netflix and similar services require. It needs
// castLabs' free EVS tool and account; without them the DRM edition still plays services that don't.
// Signing is opt-in (--sign or FOX_VMP_SIGN=1): it uploads the whole package and can stop at a hidden
// password prompt, so it is given at most SIGN_TIMEOUT_MS and never holds up a normal install.
export const SIGN_TIMEOUT_MS = 4 * 60 * 1000;
export function signForWidevine(outputPath, run = (command, args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: SIGN_TIMEOUT_MS, killSignal: 'SIGKILL' })) {
  for (const python of ['python', 'py']) {
    try {
      run(python, ['-m', 'castlabs_evs.vmp', 'sign-pkg', outputPath]);
      return { signed: true };
    } catch (error) {
      if (error.code === 'ETIMEDOUT' || error.signal === 'SIGKILL') return { signed: false, reason: 'signing took too long (castLabs may be asking for your password: run python -m castlabs_evs.account reauth)' };
      const text = `${error.stderr ?? ''}${error.stdout ?? ''}${error.message ?? ''}`;
      if (/No module named|not recognized|ENOENT/iu.test(text)) continue;
      return { signed: false, reason: text.split(/\r?\n/u).find(Boolean)?.slice(0, 300) ?? 'signing failed' };
    }
  }
  return { signed: false, reason: 'castLabs EVS is not installed' };
}

export async function packageFox({
  projectRoot,
  packager: runPackager = packager,
  validate = validateFoxPackage,
  drm = process.env.FOX_DRM === '1',
  signVmp = process.env.FOX_VMP_SIGN === '1',
  sign = signForWidevine,
  starterLists = addStarterLists,
}) {
  const resolvedRoot = path.resolve(projectRoot);
  const electronManifestPath = path.join(resolvedRoot, 'node_modules', 'electron', 'package.json');
  const electronManifest = JSON.parse(await readFile(electronManifestPath, 'utf8'));
  const options = createFoxPackageOptions({
    projectRoot: resolvedRoot,
    electronVersion: drm ? await castlabsVersionFor(electronManifest.version) : electronManifest.version,
    drm,
  });
  const expectedOutput = path.resolve(options.out, 'Squelch Browser-win32-x64');
  const outputs = await runPackager(options);

  if (!Array.isArray(outputs) || outputs.length !== 1) {
    throw new Error('Electron Packager must return exactly one output for Squelch Browser win32 x64.');
  }

  const actualOutput = path.resolve(outputs[0]);
  if (actualOutput !== expectedOutput) {
    throw new Error(`Electron Packager returned an unexpected output path: ${actualOutput}`);
  }

  await copyInstaller(resolvedRoot, actualOutput);
  const { missing } = await starterLists(actualOutput);
  if (missing.length) process.stdout.write(`Packed without these ad lists (no connection?): ${missing.join(', ')}\n`);
  await validate(actualOutput);
  if (drm && !signVmp) {
    process.stdout.write('Widevine edition built without the Netflix (VMP) signature; add --sign to sign it.\n');
  } else if (drm) {
    const signed = sign(actualOutput);
    process.stdout.write(signed.signed
      ? 'Signed for Widevine (VMP): Netflix and other strict services can play.\n'
      : `Not signed for Widevine VMP (${signed.reason}). Services that require it (such as Netflix) won't play until you set up castLabs EVS once:\n  python -m pip install --upgrade castlabs-evs\n  python -m castlabs_evs.account signup\nthen run npm run install:fox -- --drm --sign again.\n`);
  }
  return actualOutput;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  packageFox({ projectRoot })
    .then((outputPath) => {
      process.stdout.write(`Squelch Browser packaged at: ${outputPath}\n`);
    })
    .catch((error) => {
      process.stderr.write(`Squelch Browser packaging failed: ${error.message}\n`);
      process.exitCode = 1;
    });
}
