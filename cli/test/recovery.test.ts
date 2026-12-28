import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { ota } from './helpers/cli.js';
import { makeProject, type TestProject } from './helpers/project.js';
import { testServer } from './helpers/server.js';

const server = testServer('managed');
const appBase = (p: TestProject) => `/v1/orgs/${p.org}/projects/${p.project}/apps/${p.app}`;
const P1 = 'first holder passphrase';
const P2 = 'second holder passphrase';

interface Key {
  keyId: string;
  status: string;
  serial: number | null;
  certificateNotAfter: string | null;
}
interface RecoverySet {
  holders: { holder: number; ed25519PublicKey: string; lastCheckedAt: string | null }[];
}

const keys = (p: TestProject) =>
  server.call<Key[]>('GET', `${appBase(p)}/keys`, { token: p.token });
const recoverySet = (p: TestProject) =>
  server.call<RecoverySet>('GET', `/v1/orgs/${p.org}/recovery`, { token: p.token });

/** A project whose ota.json comes from `ota init` (managed key "managed"). */
async function project(framework: 'expo' | 'react-native'): Promise<TestProject> {
  const p = await makeProject(server, framework, { writeConfig: false });
  const r = await init(p);
  expect(r.code, r.err).toBe(0);
  return p;
}

function init(p: TestProject) {
  return ota(
    [
      'init',
      '--server',
      server.url,
      '--org',
      p.org,
      '--project',
      p.project,
      '--app',
      p.app,
      '--force',
    ],
    { cwd: p.dir, env: p.env },
  );
}

/** `ota recovery init` in a fresh folder outside any git tree; returns the folder. */
async function recoveryInit(p: TestProject, extra: string[] = [], env: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ota-recovery-'));
  const r = await ota(['recovery', 'init', '--org', p.org, '--server', server.url, ...extra], {
    cwd: dir,
    env: {
      ...p.env,
      OTA_RECOVERY_PASSPHRASE_1: P1,
      OTA_RECOVERY_PASSPHRASE_2: P2,
      OTA_RECOVERY_CONFIRM: 'yes',
      ...env,
    },
  });
  return { r, dir, file: (h: 1 | 2) => path.join(dir, `ota-recovery-${p.org}-holder${h}.json`) };
}

const use = (p: TestProject, args: string[], passphrase: string) =>
  ota(['recovery', ...args], {
    cwd: p.dir,
    env: { ...p.env, OTA_RECOVERY_PASSPHRASE: passphrase },
  });

describe('ota recovery init', () => {
  test('writes two encrypted 0600 holder files and registers the public halves', async () => {
    const p = await project('react-native');
    const { r, file } = await recoveryInit(p);
    expect(r.err).not.toMatch(/error:/);
    expect(r.code).toBe(0);
    for (const h of [1, 2] as const) {
      expect(statSync(file(h)).mode & 0o777).toBe(0o600);
      const text = readFileSync(file(h), 'utf8');
      expect(text).toMatch(/BEGIN ENCRYPTED PRIVATE KEY/);
      expect(text).not.toMatch(/BEGIN PRIVATE KEY/);
    }
    expect((await recoverySet(p)).holders.map((h) => h.holder)).toEqual([1, 2]);
    expect(r.out + r.err).not.toContain(P1);
    expect(r.out + r.err).not.toContain(P2);
  });

  test('refuses inside a git working tree without --force', async () => {
    const p = await project('react-native');
    const dir = mkdtempSync(path.join(tmpdir(), 'ota-recovery-git-'));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const r = await ota(['recovery', 'init', '--org', p.org, '--server', server.url], {
      cwd: dir,
      env: {
        ...p.env,
        OTA_RECOVERY_PASSPHRASE_1: P1,
        OTA_RECOVERY_PASSPHRASE_2: P2,
        OTA_RECOVERY_CONFIRM: 'yes',
      },
    });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/git/i);
    expect(readdirSync(dir).filter((f) => f.startsWith('ota-recovery'))).toEqual([]);
  });

  test('without the confirmation nothing is registered', async () => {
    const p = await project('react-native');
    const { r } = await recoveryInit(p, [], { OTA_RECOVERY_CONFIRM: 'no' });
    expect(r.code).toBe(1);
    await expect(recoverySet(p)).rejects.toThrow();
  });
});

describe('ota recovery certify / rotate / renew / check', () => {
  test('React Native: holder 2 certifies; ota init prints the recovery keys to build with', async () => {
    const p = await project('react-native');
    const { file } = await recoveryInit(p);
    const r = await use(p, ['certify', '--file', file(2)], P2);
    expect(r.err).not.toMatch(/error:/);
    expect(r.code).toBe(0);
    expect((await keys(p)).find((k) => k.keyId === 'managed')!.serial).toBe(1);
    const set = await recoverySet(p);
    const both = set.holders.map((h) => h.ed25519PublicKey).join(',');
    const i = await init(p);
    expect(i.out).toContain(
      `<meta-data android:name="dev.ota.recoveryKeys" android:value="${both}" />`,
    );
    expect(i.out).toContain(`<key>OTARecoveryKeys</key><string>${both}</string>`);
  });

  test('ota init warns when the managed key is not certified yet', async () => {
    const p = await project('react-native');
    await recoveryInit(p);
    const i = await init(p);
    expect(i.err).toMatch(/ota recovery certify/);
  });

  test('Expo: certify, then ota init writes the root certificate and the chain setting', async () => {
    const p = await project('expo');
    const { file } = await recoveryInit(p);
    expect((await use(p, ['certify', '--file', file(1)], P1)).code).toBe(0);
    const i = await init(p);
    expect(existsSync(path.join(p.dir, 'keys/ota-recovery-root.pem'))).toBe(true);
    expect(i.out).toContain('"codeSigningCertificate": "./keys/ota-recovery-root.pem"');
    expect(i.out).toContain('"codeSigningIncludeManifestResponseCertificateChain": true');
  });

  test('Expo: rotate moves releases to a new key; ota release then uses it with no ota.json change', async () => {
    const p = await project('expo');
    const { file } = await recoveryInit(p);
    await use(p, ['certify', '--file', file(1)], P1);
    const first = await ota(['release', '--from', 'dist'], { cwd: p.dir, env: p.env });
    expect(first.code, first.err).toBe(0);
    const before = readFileSync(path.join(p.dir, 'ota.json'), 'utf8');

    const r = await use(p, ['rotate', '--file', file(1)], P1);
    expect(r.err).not.toMatch(/error:/);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/re-signed 1 release/);
    const list = await keys(p);
    expect(list.find((k) => k.keyId === 'managed')!.status).toBe('retired');
    const fresh = list.find((k) => k.serial === 2)!;
    expect(fresh.status).toBe('active');

    // Restore ota.json as it was before rotating: release must still pick the new key.
    writeFileSync(path.join(p.dir, 'ota.json'), before);
    const next = await ota(['release', '--from', 'dist'], { cwd: p.dir, env: p.env });
    expect(next.code, next.err).toBe(0);
    const rel = await server.call<{ keyId: string }>(
      'GET',
      `${appBase(p)}/releases/${next.out.trim().split(' ')[1]}`,
      { token: p.token },
    );
    expect(rel.keyId).toBe(fresh.keyId);
  });

  test('React Native: rotate gives serial 2', async () => {
    const p = await project('react-native');
    const { file } = await recoveryInit(p);
    await use(p, ['certify', '--file', file(1)], P1);
    const r = await use(p, ['rotate', '--file', file(2)], P2);
    expect(r.code, r.err).toBe(0);
    expect((await keys(p)).find((k) => k.serial === 2)?.status).toBe('active');
  });

  test('Expo: renew keeps the serial and moves the expiry', async () => {
    const p = await project('expo');
    const { file } = await recoveryInit(p);
    await use(p, ['certify', '--file', file(1)], P1);
    const before = (await keys(p)).find((k) => k.keyId === 'managed')!;
    await new Promise((r) => setTimeout(r, 1100));
    const r = await use(p, ['renew', '--file', file(1)], P1);
    expect(r.code, r.err).toBe(0);
    const after = (await keys(p)).find((k) => k.keyId === 'managed')!;
    expect(after.serial).toBe(1);
    expect(after.certificateNotAfter).not.toBe(before.certificateNotAfter);
  });

  test('check records the date for that holder', async () => {
    const p = await project('react-native');
    const { file } = await recoveryInit(p);
    const r = await use(p, ['check', '--file', file(2)], P2);
    expect(r.code, r.err).toBe(0);
    const set = await recoverySet(p);
    expect(set.holders[1]!.lastCheckedAt).not.toBeNull();
    expect(set.holders[0]!.lastCheckedAt).toBeNull();
  });

  test('a wrong passphrase is a clear error and nothing is sent', async () => {
    const p = await project('react-native');
    const { file } = await recoveryInit(p);
    const r = await use(p, ['check', '--file', file(1)], 'not the passphrase');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/passphrase/i);
    expect(r.err).not.toContain('not the passphrase');
    expect((await recoverySet(p)).holders[0]!.lastCheckedAt).toBeNull();
  });

  test('status lists the holders and the app key serial', async () => {
    const p = await project('react-native');
    const { file } = await recoveryInit(p);
    await use(p, ['certify', '--file', file(1)], P1);
    const r = await ota(['recovery', 'status'], { cwd: p.dir, env: p.env });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/holder 1/);
    expect(r.out).toMatch(/managed\s+serial 1/);
  });

  test('after init --replace: ota init prints both sets, and certify --again re-certifies with the new set', async () => {
    const p = await project('react-native');
    const old = await recoveryInit(p);
    await use(p, ['certify', '--file', old.file(1)], P1);
    const oldKeys = (await recoverySet(p)).holders.map((h) => h.ed25519PublicKey);

    const fresh = await recoveryInit(p, ['--replace']);
    expect(fresh.r.code, fresh.r.err).toBe(0);
    expect(fresh.r.err).toMatch(/old and new recovery keys/);
    const newKeys = (await recoverySet(p)).holders.map((h) => h.ed25519PublicKey);
    const i = await init(p);
    expect(i.out).toContain(
      `<meta-data android:name="dev.ota.recoveryKeys" android:value="${[...newKeys, ...oldKeys].join(',')}" />`,
    );

    // Plain certify: the key is already certified (by the old set).
    const plain = await use(p, ['certify', '--file', fresh.file(1)], P1);
    expect(plain.err).toMatch(/already certified/);
    expect(plain.err).toMatch(/--again/);
    // The old set can't re-certify any more; the new one can, at the same serial.
    expect((await use(p, ['certify', '--again', '--file', old.file(2)], P2)).code).toBe(1);
    const again = await use(p, ['certify', '--again', '--file', fresh.file(2)], P2);
    expect(again.code, again.err).toBe(0);
    expect(again.err).toMatch(/Re-certified/);
    expect((await keys(p)).find((k) => k.keyId === 'managed')!.serial).toBe(1);
  });
});
