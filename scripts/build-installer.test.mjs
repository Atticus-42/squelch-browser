import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  buildInstaller, checksumText, createZip, findIscc, installerFileName, isccArguments, isccCandidates, numericVersion, parseArguments, sha256File, writeChecksums, zipFileName,
} from './build-installer.mjs';
import { CAPABILITIES_KEY, REMOVED_KEYS, REMOVED_VALUES, registryEntries } from '../fox/default-browser-registry.mjs';

const scriptPath = new URL('./installer/squelch.iss', import.meta.url);
const sha = (text) => createHash('sha256').update(text).digest('hex');

async function project(t, { version = '0.3.0', packaged = version, license = false } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'squelch-installer-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'x', version }));
  const source = path.join(root, 'dist', 'Squelch Browser-win32-x64');
  await mkdir(path.join(source, 'resources', 'app'), { recursive: true });
  await writeFile(path.join(source, 'Squelch Browser.exe'), 'exe');
  await writeFile(path.join(source, 'resources', 'app', 'package.json'), JSON.stringify({ version: packaged }));
  if (license) await writeFile(path.join(root, 'LICENSE'), 'GPL');
  return { root, source };
}

test('finds the Inno Setup compiler in the usual places, in order', () => {
  const env = { LOCALAPPDATA: 'C:\\Profiles\\a\\AppData\\Local', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files', PATH: 'C:\\tools;C:\\bin' };
  const candidates = isccCandidates(env);
  assert.equal(candidates[0], 'C:\\Profiles\\a\\AppData\\Local\\Programs\\Inno Setup 6\\ISCC.exe');
  assert.ok(candidates.includes('C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe'));
  assert.ok(candidates.includes('C:\\tools\\ISCC.exe'));
  assert.equal(isccCandidates({ ...env, ISCC_PATH: 'D:\\x\\ISCC.exe' })[0], 'D:\\x\\ISCC.exe');
  assert.equal(findIscc({ env, exists: (file) => file.startsWith('C:\\Program Files (x86)') }), 'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe');
  assert.equal(findIscc({ env, explicit: 'E:\\iscc.exe', exists: () => true }), 'E:\\iscc.exe');
  assert.throws(() => findIscc({ env, exists: () => false }), /Inno Setup .* was not found/u);
});

test('Windows file versions are four numbers', () => {
  assert.equal(numericVersion('0.1.0'), '0.1.0.0');
  assert.equal(numericVersion('v2.10.3-beta.4'), '2.10.3.0');
  assert.throws(() => numericVersion('next'), /Not a version/u);
});

test('the compiler gets the version, the folders and the optional pieces as defines', () => {
  const base = { script: 'squelch.iss', version: '1.2.3', source: 'C:\\p\\Squelch Browser-win32-x64', outDir: 'C:\\out' };
  assert.deepEqual(isccArguments(base), ['/DAppVersion=1.2.3', '/DNumericVersion=1.2.3.0', '/DSourceDir=C:\\p\\Squelch Browser-win32-x64', '/DOutputDir=C:\\out', 'squelch.iss']);
  assert.deepEqual(isccArguments({ ...base, license: 'C:\\LICENSE', sandbox: true }).slice(4, 6), ['/DLicenseFile=C:\\LICENSE', '/DSandbox=1']);
  assert.equal(installerFileName('1.2.3'), 'Squelch-Browser-Setup-1.2.3.exe');
  assert.equal(installerFileName('1.2.3', { sandbox: true }), 'Squelch-Browser-Setup-1.2.3-test.exe');
  assert.equal(zipFileName('1.2.3'), 'Squelch-Browser-1.2.3-win32-x64.zip');
});

test('checksums are written in sha256sum format, one line per file', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'squelch-sums-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'b.exe'), 'bee');
  await writeFile(path.join(dir, 'a.zip'), 'ay');
  assert.equal(await sha256File(path.join(dir, 'a.zip')), sha('ay'));
  const { file, entries } = await writeChecksums(dir, ['b.exe', 'a.zip']);
  assert.equal(entries.length, 2);
  assert.equal(await readFile(file, 'utf8'), `${sha('ay')}  a.zip\n${sha('bee')}  b.exe\n`);
  assert.equal(checksumText([{ name: 'x', hash: 'h' }]), 'h  x\n');
});

test('builds the installer, zips the package on request and writes checksums for both', async (t) => {
  const { root, source } = await project(t, { license: true });
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, ...args]);
    if (command === 'ISCC.exe') {
      const output = args.find((arg) => arg.startsWith('/DOutputDir=')).slice('/DOutputDir='.length);
      await writeFile(path.join(output, 'Squelch-Browser-Setup-0.3.0.exe'), 'setup');
    } else {
      await writeFile(args[args.indexOf('-f') + 1], 'zipped');
    }
    return '';
  };
  const log = [];
  const result = await buildInstaller({ projectRoot: root, zip: true, iscc: 'ISCC.exe', isccExists: () => true, env: {}, run, log: (line) => log.push(line) });
  assert.equal(path.basename(result.installer), 'Squelch-Browser-Setup-0.3.0.exe');
  assert.deepEqual(result.files, ['Squelch-Browser-Setup-0.3.0.exe', 'Squelch-Browser-0.3.0-win32-x64.zip']);
  const [compile, zip] = calls;
  assert.ok(compile.includes('/DAppVersion=0.3.0'));
  assert.ok(compile.includes(`/DSourceDir=${source}`));
  assert.ok(compile.includes(`/DLicenseFile=${path.join(root, 'LICENSE')}`));
  assert.equal(compile.at(-1), path.join(root, 'scripts', 'installer', 'squelch.iss'));
  assert.deepEqual(zip.slice(1, 4), ['-a', '-c', '-f']);
  assert.equal(zip.at(-1), 'Squelch Browser-win32-x64');
  const sums = await readFile(path.join(root, 'dist', 'release', 'SHA256SUMS.txt'), 'utf8');
  assert.equal(sums, `${sha('zipped')}  Squelch-Browser-0.3.0-win32-x64.zip\n${sha('setup')}  Squelch-Browser-Setup-0.3.0.exe\n`.split('\n').sort((a, b) => a.localeCompare(b)).filter(Boolean).join('\n') + '\n');
  assert.ok(log.length >= 2);
});

test('without --zip only the installer is listed', async (t) => {
  const { root } = await project(t);
  const run = async (command, args) => {
    await writeFile(path.join(args.find((arg) => arg.startsWith('/DOutputDir=')).slice(12), 'Squelch-Browser-Setup-0.3.0.exe'), 'setup');
    return '';
  };
  const result = await buildInstaller({ projectRoot: root, iscc: 'ISCC.exe', isccExists: () => true, env: {}, run, log: () => {} });
  assert.deepEqual(result.files, ['Squelch-Browser-Setup-0.3.0.exe']);
  assert.equal(await readFile(result.checksums, 'utf8'), `${sha('setup')}  Squelch-Browser-Setup-0.3.0.exe\n`);
});

test('refuses a stale package, a missing package and a compiler that produced nothing', async (t) => {
  const stale = await project(t, { version: '0.4.0', packaged: '0.3.0' });
  await assert.rejects(buildInstaller({ projectRoot: stale.root, iscc: 'ISCC.exe', isccExists: () => true, env: {}, run: async () => '', log: () => {} }), /version 0\.3\.0 but package\.json says 0\.4\.0/u);
  const missing = await project(t);
  await rm(missing.source, { recursive: true });
  await assert.rejects(buildInstaller({ projectRoot: missing.root, iscc: 'ISCC.exe', isccExists: () => true, env: {}, run: async () => '', log: () => {} }), /not a packaged Squelch/u);
  const silent = await project(t);
  await assert.rejects(buildInstaller({ projectRoot: silent.root, iscc: 'ISCC.exe', isccExists: () => true, env: {}, run: async () => '', log: () => {} }), /Setup-0\.3\.0\.exe is missing/u);
});

test('the ZIP is made with the system tar from the package folder', async (t) => {
  const { source, root } = await project(t);
  const calls = [];
  const zipPath = path.join(root, 'z.zip');
  await createZip({ source, zipPath, run: async (command, args) => { calls.push([command, ...args]); return ''; } });
  assert.match(calls[0][0], /tar(\.exe)?$/u);
  assert.deepEqual(calls[0].slice(1), ['-a', '-c', '-f', zipPath, '-C', path.dirname(source), 'Squelch Browser-win32-x64']);
});

test('command-line options', () => {
  assert.deepEqual(parseArguments([]), { zip: false, sandbox: false });
  const parsed = parseArguments(['--zip', '--sandbox', '--source', 'a', '--out', 'b', '--iscc', 'c']);
  assert.equal(parsed.zip, true);
  assert.equal(parsed.sandbox, true);
  assert.equal(parsed.source, path.resolve('a'));
  assert.equal(parsed.outDir, path.resolve('b'));
  assert.equal(parsed.iscc, path.resolve('c'));
  assert.throws(() => parseArguments(['--nope']), /Unknown option/u);
  assert.throws(() => parseArguments(['--out']), /needs a value/u);
});

/* The Inno Setup script is checked as text: it can't be compiled on every machine, but the things
   that matter (per-user install, the same browser registration as the ZIP installer, no stray files) can. */
const script = await readFile(scriptPath, 'utf8');
const section = (name) => {
  const match = new RegExp(`^\\[${name}\\]\\r?\\n([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, 'mu').exec(script);
  assert.ok(match, `[${name}] section`);
  return match[1].split(/\r?\n/u).filter((line) => line.trim() && !line.startsWith(';'));
};

test('squelch.iss installs per user, with a fixed id, an icon, and closes a running Squelch', async () => {
  const setup = section('Setup').join('\n');
  assert.match(setup, /^PrivilegesRequired=lowest$/mu);
  assert.match(setup, /^DefaultDirName=\{localappdata\}\\Programs\\\{#FolderName\}$/mu);
  assert.match(setup, /^AppId=\{\{[0-9A-F-]{36}\}$/mu);
  assert.match(setup, /^AppVersion=\{#AppVersion\}$/mu);
  assert.match(setup, /^OutputBaseFilename=Squelch-Browser-Setup-\{#AppVersion\}/mu);
  assert.match(script, /fox\\assets\\squelch\.ico/u);
  assert.ok(existsSync(new URL('../fox/assets/squelch.ico', import.meta.url)));
  assert.match(setup, /^InfoBeforeFile=\{#LicenseFile\}$/mu);
  // The production and test identities must differ everywhere that could touch a real install.
  const ids = [...script.matchAll(/^AppId=\{\{([0-9A-F-]{36})\}$/gmu)].map((match) => match[1]);
  assert.equal(new Set(ids).size, 2);
  assert.ok(!/[^\x00-\x7f]/u.test(script), 'ASCII only, so any Inno Setup codepage reads it the same');
});

// On 31 December 2026 an update closed the program that runs GitHub's test machine: Windows' Restart
// Manager closes everything that has one of Squelch's files open, an antivirus or a backup included.
test('squelch.iss closes only Squelch, and changes nothing while its files are in use', () => {
  const setup = section('Setup').join('\n');
  assert.match(setup, /^CloseApplications=no$/mu);
  assert.doesNotMatch(setup, /^RestartApplications=yes$/mu);
  const part = (name) => {
    const match = new RegExp(`^(?:function|procedure) ${name}\\b[\\s\\S]*?^end;`, 'mu').exec(script);
    assert.ok(match, name);
    return match[0];
  };
  // Only processes started from Squelch's own exe are ever ended.
  assert.match(part('FindSquelch'), /WHERE ExecutablePath = /u);
  assert.equal(script.match(/\.Terminate\b/gu).length, 1);
  assert.match(part('CloseSquelch'), /FindSquelch\(ExePath\)[\s\S]*\.Terminate/u);
  // Setup says so and stops before the first file is replaced; the uninstaller waits too.
  const prepare = part('PrepareToInstall');
  assert.ok(prepare.indexOf('CloseSquelch') > 0 && prepare.indexOf('CloseSquelch') < prepare.indexOf('WaitUntilFree'));
  assert.match(prepare, /if not WaitUntilFree\(.*\) then\s+Result := /u);
  assert.match(part('CurUninstallStepChanged'), /CurUninstallStep = usUninstall[\s\S]*CloseSquelch[\s\S]*WaitUntilFree/u);
});

test('squelch.iss ships the package without the ZIP edition\'s scripts, and has icons and an uninstaller entry', () => {
  const files = section('Files').join('\n');
  assert.match(files, /Source: "\{#SourceDir\}\\\*"; DestDir: "\{app\}"/u);
  for (const name of ['Install-Fox.ps1', 'Uninstall-Fox.ps1', 'Install Squelch Browser.cmd']) assert.ok(files.includes(name), `${name} excluded`);
  assert.match(files, /recursesubdirs/u);
  const icons = section('Icons').join('\n');
  assert.match(icons, /\{autoprograms\}/u);
  assert.match(icons, /\{autodesktop\}[^\n]*Tasks: desktopicon/u);
  assert.match(section('Tasks').join('\n'), /desktopicon.*Flags: unchecked/u);
  assert.match(section('InstallDelete').join('\n'), /\{app\}\\resources\\app/u);
  assert.match(section('Setup').join('\n'), /^UninstallDisplayIcon=\{app\}\\\{#ExeName\}$/mu);
  // No elevated writes anywhere: everything is under the current user.
  for (const line of section('Registry')) assert.match(line, /^Root: HKCU;/u);
});

// Parses the [Registry] lines as written for the real (non-test) edition.
function scriptRegistry() {
  const exe = 'C:\\Apps\\Squelch Browser\\Squelch Browser.exe';
  const settle = (text) => text.replaceAll('{#Suffix}', '').replaceAll('{#DisplayName}', 'Squelch Browser').replaceAll('{#ExeName}', 'Squelch Browser.exe').replaceAll('{app}\\Squelch Browser.exe', exe).replaceAll('""', '"');
  const field = (line, name) => {
    const match = new RegExp(`${name}: ("(?:[^"]|"")*"|[^;]*)(?:;|$)`, 'u').exec(line);
    return match ? settle(match[1].replace(/^"|"$/gu, (quote) => (match[1].startsWith('"') ? '' : quote))) : null;
  };
  return { exe, entries: section('Registry').map((line) => ({ key: field(line, 'Subkey'), name: field(line, 'ValueName') || null, value: field(line, 'ValueData'), flags: field(line, 'Flags') })) };
}

test('squelch.iss registers Squelch as a browser with exactly the keys the app and Install-Fox.ps1 use', () => {
  const { exe, entries } = scriptRegistry();
  const expected = registryEntries(exe);
  assert.equal(entries.length, expected.length);
  for (const item of expected) {
    const found = entries.find((entry) => entry.key === item.key && entry.name === item.name);
    assert.ok(found, `${item.key} ${item.name ?? '(default)'}`);
    assert.equal(found.value, item.value, `${item.key} ${item.name ?? '(default)'}`);
  }
});

test('squelch.iss removes the same keys on uninstall, and nothing else', () => {
  const { entries } = scriptRegistry();
  const deleted = entries.filter((entry) => /uninsdeletekey/u.test(entry.flags ?? '')).map((entry) => entry.key).sort();
  assert.deepEqual(deleted, [...REMOVED_KEYS].sort());
  const values = entries.filter((entry) => /uninsdeletevalue/u.test(entry.flags ?? ''));
  assert.deepEqual(values.map(({ key, name }) => ({ key, name })), REMOVED_VALUES);
  assert.ok(entries.every((entry) => !entry.key.startsWith('Software\\Clients') || entry.key.startsWith(CAPABILITIES_KEY.split('\\Capabilities')[0])));
});

test('the test identity of the installer shares nothing with a real install', () => {
  for (const line of section('Registry')) {
    assert.match(line, /SquelchBrowser\{#Suffix\}|SquelchHTML\{#Suffix\}|RegisteredApplications/u);
  }
  assert.match(script, /#ifdef Sandbox\r?\n\s*#define Suffix "Test"/u);
  assert.match(script, /DisplayName "Squelch Browser \(test\)"/u);
  assert.match(script, /FolderName "Squelch Browser Test"/u);
  // Closing and migration code that could reach a real install is left out of test builds.
  assert.match(script, /#ifndef Sandbox\r?\n\/\/ An install made with the ZIP/u);
});

test('squelch.iss starts Squelch again after a silent install only when the updater asks with /RELAUNCH=1', async () => {
  const run = section('Run');
  // The wizard's own "Launch" tick box never runs silently, and the updater's entry only runs silently.
  assert.equal(run.filter((line) => /^Filename:/u.test(line)).length, 2);
  assert.ok(run.some((line) => /Flags: nowait postinstall skipifsilent$/u.test(line)));
  assert.ok(run.some((line) => /^Filename: "\{app\}\\\{#ExeName\}"; Flags: nowait skipifnotsilent; Check: RelaunchRequested$/u.test(line)));
  assert.match(script, /function RelaunchRequested: Boolean;\r?\nbegin\r?\n\s+Result := ExpandConstant\('\{param:RELAUNCH\|0\}'\) = '1';/u);
  // The switches Squelch passes are the ones this script understands.
  const updater = await readFile(new URL('../fox/release-update.mjs', import.meta.url), 'utf8');
  assert.match(updater, /"\/VERYSILENT", "\/SUPPRESSMSGBOXES", "\/NORESTART", "\/SP-", "\/NOCANCEL", "\/NORESTARTAPPLICATIONS"/u);
  assert.match(updater, /"\/RELAUNCH=1"/u);
});
