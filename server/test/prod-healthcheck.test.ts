import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

// The production server's container healthcheck (infra/prod/compose.yml): healthy when ready, or when
// only the key safe (sealed) and/or crash events (ClickHouse) fail, so neither takes OTA updates down.
const compose = readFileSync(join(__dirname, '..', '..', 'infra', 'prod', 'compose.yml'), 'utf8');
const line = compose
  .split('\n')
  .find((l) => l.includes("fetch('http://127.0.0.1:4000/health/ready')"));
const check = (JSON.parse(line!.trim().replace(/^test:\s*/, '')) as string[])[3]!;

let reply = { status: 200, body: {} as object };
let server: Server;
let port = 0;
beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(reply.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply.body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const healthy = (status: number, failing?: string[]): Promise<boolean> => {
  reply = { status, body: failing ? { status: 'not_ready', failing } : { status: 'ready' } };
  const body = check.replace('127.0.0.1:4000', `127.0.0.1:${port}`);
  return new Promise((resolve) => execFile(process.execPath, ['-e', body], (err) => resolve(!err)));
};

describe('production server healthcheck', () => {
  test('ready is healthy', async () => expect(await healthy(200)).toBe(true));
  test('only the key safe failing is healthy', async () =>
    expect(await healthy(503, ['key_safe'])).toBe(true));
  test('only crash events failing is healthy', async () =>
    expect(await healthy(503, ['events'])).toBe(true));
  test('key safe and crash events failing is healthy', async () =>
    expect(await healthy(503, ['key_safe', 'events'])).toBe(true));
  test('the database failing is unhealthy', async () =>
    expect(await healthy(503, ['database'])).toBe(false));
  test('the database failing with crash events is unhealthy', async () =>
    expect(await healthy(503, ['events', 'database'])).toBe(false));
});
