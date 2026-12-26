import { describe, expect, test } from 'vitest';
import { Api } from '../src/core/api.js';
import { ota } from './helpers/cli.js';
import { testServer } from './helpers/server.js';

const server = testServer();

describe('Api', () => {
  test('surfaces the server error message and fields', async () => {
    const { cookie } = await server.user();
    const api = new Api(server.url, await server.token(cookie), 'file');
    await expect(api.post('/v1/orgs', { name: '', slug: 'x' })).rejects.toThrow(/name/i);
  });

  test('401 with a file token says run ota login; with OTA_TOKEN says check OTA_TOKEN', async () => {
    await expect(new Api(server.url, 'ota_pat_bogus', 'file').get('/v1/me')).rejects.toThrow(
      /ota login/,
    );
    await expect(new Api(server.url, 'ota_pat_bogus', 'env').get('/v1/me')).rejects.toThrow(
      /OTA_TOKEN/,
    );
  });
});

describe('run()', () => {
  test('existing ota doctor still works through run()', async () => {
    const r = await ota(['doctor']);
    expect([0, 1]).toContain(r.code);
    expect(r.out).toMatch(/Node/);
  });

  test('an unknown command exits 1 with commander’s message', async () => {
    const r = await ota(['nope']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/unknown command/);
  });
});
