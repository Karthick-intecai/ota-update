import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};
const bin = fileURLToPath(new URL('../dist/index.js', import.meta.url));

test('`ota --version` prints the package.json version', () => {
  const out = execFileSync(process.execPath, [bin, '--version'], { encoding: 'utf8' });
  expect(out.trim()).toBe(pkg.version);
});

test('the built `ota --help` lists every command (catches import cycles the in-process tests miss)', () => {
  const out = execFileSync(process.execPath, [bin, '--help'], { encoding: 'utf8' });
  for (const cmd of [
    'doctor',
    'login',
    'logout',
    'init',
    'keys',
    'release',
    'deploy',
    'rollout',
    'pause',
    'resume',
    'rollback',
  ]) {
    expect(out).toMatch(new RegExp(`^\\s+${cmd}\\b`, 'm'));
  }
});

test('`ota -v` and `ota -V` print the version too', () => {
  for (const flag of ['-v', '-V']) {
    const out = execFileSync(process.execPath, [bin, flag], { encoding: 'utf8' });
    expect(out.trim()).toBe(pkg.version);
  }
});

test('`ota --help` shows -v for the version', () => {
  const out = execFileSync(process.execPath, [bin, '--help'], { encoding: 'utf8' });
  expect(out).toMatch(/-v, --version/);
});
