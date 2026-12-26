import { mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { loadConfig, type OtaConfig } from '../src/core/config.js';
import { credentialsPath, deleteToken, readToken, saveToken } from '../src/core/credentials.js';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'ota-cli-test-'));
const CONFIG: OtaConfig = {
  server: 'https://ota.example',
  org: 'acme',
  project: 'shop',
  app: 'app',
  framework: 'expo',
  platforms: ['android'],
  signing: { keyId: 'main', privateKey: 'keys/ota-main-private.pem' },
};

describe('credentials', () => {
  test('credentials file and directory get modes 0600 and 0700', () => {
    const env = { XDG_CONFIG_HOME: tmp() };
    saveToken(env, 'https://ota.example', 'tok', new Date(Date.now() + 1000));
    const file = credentialsPath(env);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    expect(readToken(env, 'https://ota.example')).toEqual({ token: 'tok', source: 'file' });
    deleteToken(env, 'https://ota.example');
    expect(readToken(env, 'https://ota.example')).toBeNull();
  });

  test('OTA_TOKEN beats the file', () => {
    const env = { XDG_CONFIG_HOME: tmp(), OTA_TOKEN: 'from-env' };
    saveToken(env, 'https://ota.example', 'tok', new Date(Date.now() + 1000));
    expect(readToken(env, 'https://ota.example')).toEqual({ token: 'from-env', source: 'env' });
  });
});

describe('ota.json', () => {
  test('loadConfig finds ota.json in a parent folder', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'ota.json'), JSON.stringify(CONFIG));
    const sub = path.join(dir, 'src', 'deep');
    mkdirSync(sub, { recursive: true });
    const found = await loadConfig(sub, {});
    expect(found.dir).toBe(dir);
    expect(found.config.org).toBe('acme');
  });

  test('OTA_SERVER beats ota.json', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'ota.json'), JSON.stringify(CONFIG));
    expect((await loadConfig(dir, { OTA_SERVER: 'http://localhost:9' })).config.server).toBe(
      'http://localhost:9',
    );
  });

  test('no ota.json → a CliError telling the user to run ota init', async () => {
    await expect(loadConfig(tmp(), {})).rejects.toThrow(/ota init/);
  });
});
