import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { publishUpdate } from '../src/publish.ts';
import { loadLatestUpdate } from '../src/store.ts';
import { FIXTURE_UPDATES, ID1 } from './helpers.ts';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const exportDir = path.join(FIXTURE_UPDATES, 'poc-1', ID1);
let updatesDir: string;

beforeEach(async () => {
  updatesDir = await mkdtemp(path.join(tmpdir(), 'poc-publish-'));
});
afterEach(async () => {
  await rm(updatesDir, { recursive: true, force: true });
});

const publish = (now: Date, dir = exportDir) =>
  publishUpdate({
    exportDir: dir,
    expoConfigPath: path.join(exportDir, 'expoConfig.json'),
    updatesDir,
    runtimeVersion: 'poc-1',
    now,
  });

describe('publishUpdate', () => {
  test('publish creates update', async () => {
    const now = new Date('2026-12-23T10:00:00.000Z');
    const { id, dir } = await publish(now);
    expect(id).toMatch(UUID_V4);
    const info = JSON.parse(await readFile(path.join(dir, 'update.json'), 'utf8'));
    expect(info).toEqual({ id, createdAt: now.toISOString() });
    expect((await loadLatestUpdate(updatesDir, 'poc-1', 'android'))?.id).toBe(id);
  });

  test('second publish becomes latest', async () => {
    const t = new Date('2026-12-23T10:00:00.000Z');
    await publish(t);
    const second = await publish(new Date(t.getTime() + 1000));
    expect((await loadLatestUpdate(updatesDir, 'poc-1', 'android'))?.id).toBe(second.id);
  });

  test('missing metadata.json → throws', async () => {
    await expect(publish(new Date(), updatesDir)).rejects.toThrow(/metadata\.json/);
  });
});
