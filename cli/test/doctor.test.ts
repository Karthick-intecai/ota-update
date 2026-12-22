import { describe, expect, test } from 'vitest';
import { doctorExitCode, runChecks, type Exec } from '../src/doctor/checks.js';

type Reply = { code?: number; stdout?: string; stderr?: string; throws?: NodeJS.ErrnoException };

/** Fake exec keyed by "cmd arg1 arg2". Unknown commands behave as "not installed" (ENOENT). */
function fakeExec(replies: Record<string, Reply>): Exec {
  return async (cmd, args) => {
    const r = replies[[cmd, ...args].join(' ')];
    if (!r || r.throws) {
      throw r?.throws ?? Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: 'ENOENT' });
    }
    return { code: r.code ?? 0, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
}

const allOk: Record<string, Reply> = {
  'pnpm --version': { stdout: '11.13.0\n' },
  'docker --version': { stdout: 'Docker version 29.8.2\n' },
  'docker info': { stdout: 'Server Version: 29.8.2\n' },
  'java -version': { stderr: 'openjdk version "17.0.19" 2026-04-21\n' },
  'adb --version': { stdout: 'Android Debug Bridge version 1.0.41\n' },
  'xcodebuild -version': { stdout: 'Xcode 26.5\nBuild version 17F42\n' },
  'pod --version': { stdout: '1.16.2\n' },
};
const opts = {
  nodeVersion: 'v24.17.0',
  platform: 'darwin' as NodeJS.Platform,
  dirExists: () => true,
};
const env = { ANDROID_HOME: '/sdk' };

const find = (r: Awaited<ReturnType<typeof runChecks>>, name: string) =>
  r.find((c) => c.name === name);

describe('ota doctor checks', () => {
  test('all tools present → every check ok and exit code 0', async () => {
    const r = await runChecks(fakeExec(allOk), env, opts);
    expect(r.map((c) => c.status)).toEqual(Array(r.length).fill('ok'));
    expect(doctorExitCode(r)).toBe(0);
  });

  test('docker daemon down is reported as fail with a Docker Desktop hint, not thrown', async () => {
    const exec = fakeExec({
      ...allOk,
      'docker info': { code: 1, stderr: 'Cannot connect to the Docker daemon' },
    });
    const r = await runChecks(exec, env, opts);
    expect(find(r, 'Docker daemon')).toMatchObject({
      status: 'fail',
      hint: expect.stringMatching(/Docker Desktop/),
    });
    expect(doctorExitCode(r)).toBe(1);
  });

  test('missing ANDROID_HOME → Android SDK missing with hint', async () => {
    const r = await runChecks(fakeExec(allOk), {}, opts);
    expect(find(r, 'Android SDK')).toMatchObject({
      status: 'missing',
      hint: expect.stringMatching(/ANDROID_HOME/),
    });
    expect(doctorExitCode(r)).toBe(1);
  });

  test('binary not installed (ENOENT) → missing, never throws', async () => {
    const { 'pod --version': _pod, ...noPod } = allOk;
    const r = await runChecks(fakeExec(noPod), env, opts);
    expect(find(r, 'CocoaPods')).toMatchObject({ status: 'missing' });
  });

  test('Node below 22.13 → fail (pnpm 11 requires >= 22.13)', async () => {
    const r = await runChecks(fakeExec(allOk), env, { ...opts, nodeVersion: 'v22.12.0' });
    expect(find(r, 'Node >= 22.13')?.status).toBe('fail');
  });

  test('Node 20 → fail', async () => {
    const r = await runChecks(fakeExec(allOk), env, { ...opts, nodeVersion: 'v20.19.0' });
    expect(find(r, 'Node >= 22.13')?.status).toBe('fail');
  });

  test('Node exactly 22.13.0 → ok', async () => {
    const r = await runChecks(fakeExec(allOk), env, { ...opts, nodeVersion: 'v22.13.0' });
    expect(find(r, 'Node >= 22.13')?.status).toBe('ok');
  });

  test('Java below 17 → fail', async () => {
    const exec = fakeExec({ ...allOk, 'java -version': { stderr: 'java version "1.8.0_391"\n' } });
    const r = await runChecks(exec, env, opts);
    expect(find(r, 'Java 17+')?.status).toBe('fail');
  });

  test('Xcode on non-macOS → warn "macOS only", does not fail the run', async () => {
    const r = await runChecks(fakeExec(allOk), env, { ...opts, platform: 'linux' });
    expect(find(r, 'Xcode')).toMatchObject({
      status: 'warn',
      detail: expect.stringMatching(/macOS only/),
    });
    expect(find(r, 'CocoaPods')?.status).toBe('warn');
    expect(doctorExitCode(r)).toBe(0);
  });
});
