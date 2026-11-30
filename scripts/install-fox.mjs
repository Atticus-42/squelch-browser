// One command to build Squelch and install or update it: `npm run install:fox`.
// Packages the Windows app, then runs its per-user installer, which closes a running Squelch
// (your tabs are saved and come back), replaces the program files, and starts it again.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageFox } from './package-fox.mjs';

export function installerCommand(outputPath, extraArgs = []) {
  return {
    command: 'powershell.exe',
    args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(outputPath, 'Install-Fox.ps1'), ...extraArgs],
  };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  try {
    // --drm builds the Widevine (DRM) edition for streaming services; other arguments go to the installer.
    // --sign also signs it for Netflix (Widevine VMP), which is slow and needs a castLabs account.
    const drm = process.argv.includes('--drm');
    const signVmp = process.argv.includes('--sign') || process.env.FOX_VMP_SIGN === '1';
    const outputPath = await packageFox({ projectRoot, drm: drm || process.env.FOX_DRM === '1', signVmp });
    process.stdout.write(`Squelch Browser packaged at: ${outputPath}\n`);
    const { command, args } = installerCommand(outputPath, process.argv.slice(2).filter((arg) => arg !== '--drm' && arg !== '--sign'));
    const child = spawn(command, args, { stdio: 'inherit' });
    child.on('exit', (code) => { process.exitCode = code ?? 1; });
  } catch (error) {
    process.stderr.write(`Squelch Browser install failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
