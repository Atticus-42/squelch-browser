// Builds the release files from an already packaged Squelch (npm run package:fox:win32-x64):
//   dist/release/Squelch-Browser-Setup-<version>.exe     the Inno Setup installer
//   dist/release/Squelch-Browser-<version>-win32-x64.zip  the ZIP edition (with Install-Fox.ps1), with --zip
//   dist/release/SHA256SUMS.txt                           hashes of the files above, in sha256sum format
// Usage: node scripts/build-installer.mjs [--zip] [--source <folder>] [--out <folder>] [--sandbox] [--iscc <path>]
// --sandbox builds a differently named test installer (its own folder, shortcuts and registry keys).
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCommand, tarPath } from '../fox/updater.mjs';

const PACKAGE_FOLDER = 'Squelch Browser-win32-x64';

// Where Inno Setup's compiler usually lives (a per-user winget install, then the machine-wide ones).
export function isccCandidates(env = process.env) {
  const candidates = [];
  if (env.ISCC_PATH) candidates.push(env.ISCC_PATH);
  if (env.LOCALAPPDATA) candidates.push(path.win32.join(env.LOCALAPPDATA, 'Programs', 'Inno Setup 6', 'ISCC.exe'));
  for (const base of [env['ProgramFiles(x86)'], env.ProgramFiles, env.ProgramW6432]) {
    if (base) candidates.push(path.win32.join(base, 'Inno Setup 6', 'ISCC.exe'));
  }
  for (const folder of String(env.PATH ?? env.Path ?? '').split(';').filter(Boolean)) candidates.push(path.win32.join(folder, 'ISCC.exe'));
  return [...new Set(candidates)];
}

export function findIscc({ env = process.env, exists = existsSync, explicit } = {}) {
  const found = [explicit, ...isccCandidates(env)].filter(Boolean).find((candidate) => exists(candidate));
  if (!found) throw new Error('Inno Setup (ISCC.exe) was not found. Install it (winget install JRSoftware.InnoSetup, or choco install innosetup) or pass --iscc <path>.');
  return found;
}

// "0.1.0-beta.2" -> "0.1.0.0": Windows file versions are four plain numbers.
export function numericVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/u.exec(String(version));
  if (!match) throw new Error(`Not a version: ${version}`);
  return `${match[1]}.${match[2]}.${match[3]}.0`;
}

export function isccArguments({ script, version, source, outDir, license, sandbox = false }) {
  return [
    `/DAppVersion=${version}`,
    `/DNumericVersion=${numericVersion(version)}`,
    `/DSourceDir=${source}`,
    `/DOutputDir=${outDir}`,
    ...(license ? [`/DLicenseFile=${license}`] : []),
    ...(sandbox ? ['/DSandbox=1'] : []),
    script,
  ];
}

export function installerFileName(version, { sandbox = false } = {}) {
  return `Squelch-Browser-Setup-${version}${sandbox ? '-test' : ''}.exe`;
}

export const zipFileName = (version) => `Squelch-Browser-${version}-win32-x64.zip`;

export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file).on('error', reject).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')));
  });
}

// One "<hash>  <name>" line per file, the format `sha256sum -c` (and Get-FileHash scripts) understand.
export const checksumText = (entries) => `${[...entries].sort((a, b) => a.name.localeCompare(b.name)).map(({ hash, name }) => `${hash}  ${name}`).join('\n')}\n`;

export async function writeChecksums(outDir, names) {
  const entries = [];
  for (const name of names) entries.push({ name, hash: await sha256File(path.join(outDir, name)) });
  const file = path.join(outDir, 'SHA256SUMS.txt');
  await writeFile(file, checksumText(entries));
  return { file, entries };
}

// The ZIP edition: the packaged folder zipped with Windows' own tar, which extracts to "Squelch Browser-win32-x64".
export async function createZip({ source, zipPath, run = runCommand }) {
  await rm(zipPath, { force: true });
  await run(tarPath(), ['-a', '-c', '-f', zipPath, '-C', path.dirname(source), path.basename(source)], { timeout: 30 * 60 * 1000 });
  return zipPath;
}

async function packagedVersion(source) {
  try {
    return JSON.parse(await readFile(path.join(source, 'resources', 'app', 'package.json'), 'utf8')).version;
  } catch {
    throw new Error(`${source} is not a packaged Squelch (no resources/app/package.json). Run npm run package:fox:win32-x64 first.`);
  }
}

export async function buildInstaller({
  projectRoot,
  source = path.join(projectRoot, 'dist', PACKAGE_FOLDER),
  outDir = path.join(projectRoot, 'dist', 'release'),
  zip = false,
  sandbox = false,
  iscc,
  isccExists = existsSync,
  env = process.env,
  run = runCommand,
  log = (message) => process.stdout.write(`${message}\n`),
} = {}) {
  const version = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8')).version;
  const inside = await packagedVersion(source);
  // A stale package folder would otherwise ship under the new version's name.
  if (inside !== version) throw new Error(`The packaged app is version ${inside} but package.json says ${version}. Package again first.`);
  if (!existsSync(path.join(source, 'Squelch Browser.exe'))) throw new Error(`${source} has no Squelch Browser.exe.`);
  const compiler = findIscc({ env, explicit: iscc, exists: isccExists });
  const licenses = [path.join(projectRoot, 'LICENSE'), path.join(source, 'resources', 'app', 'LICENSE')];
  const license = licenses.find((file) => existsSync(file));
  await mkdir(outDir, { recursive: true });
  const installer = installerFileName(version, { sandbox });
  await rm(path.join(outDir, installer), { force: true });

  log(`Compiling ${installer} with ${compiler} ...`);
  await run(compiler, isccArguments({ script: path.join(projectRoot, 'scripts', 'installer', 'squelch.iss'), version, source, outDir, license, sandbox }), { timeout: 30 * 60 * 1000 });
  if (!existsSync(path.join(outDir, installer))) throw new Error(`Inno Setup finished but ${installer} is missing from ${outDir}.`);

  const names = [installer];
  if (zip) {
    const zipName = zipFileName(version);
    log(`Zipping ${zipName} ...`);
    await createZip({ source, zipPath: path.join(outDir, zipName), run });
    names.push(zipName);
  }
  const { file } = await writeChecksums(outDir, names);
  log(`Wrote ${names.join(', ')} and ${path.basename(file)} in ${outDir}`);
  return { outDir, installer: path.join(outDir, installer), checksums: file, files: names };
}

export function parseArguments(argv) {
  const options = { zip: false, sandbox: false };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    const value = () => {
      const next = argv[++index];
      if (!next) throw new Error(`${argument} needs a value.`);
      return path.resolve(next);
    };
    if (argument === '--zip') options.zip = true;
    else if (argument === '--sandbox') options.sandbox = true;
    else if (argument === '--source') options.source = value();
    else if (argument === '--out') options.outDir = value();
    else if (argument === '--iscc') options.iscc = value();
    else throw new Error(`Unknown option ${argument}.`);
  }
  return options;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  try {
    await buildInstaller({ projectRoot, ...parseArguments(process.argv.slice(2)) });
  } catch (error) {
    process.stderr.write(`Squelch Browser installer build failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
