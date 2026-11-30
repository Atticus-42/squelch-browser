import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { installerCommand } from './install-fox.mjs';

test('runs the packaged installer with PowerShell and passes options through', () => {
  const output = path.join('dist', 'Squelch Browser-win32-x64');
  assert.deepEqual(installerCommand(output, ['-NoLaunch']), {
    command: 'powershell.exe',
    args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(output, 'Install-Fox.ps1'), '-NoLaunch'],
  });
});
