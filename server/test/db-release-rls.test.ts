import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { withTenant } from '../src/db/client';
import {
  appSequences,
  apps,
  blobs,
  channels,
  deployments,
  environments,
  organizations,
  patchJobs,
  patches,
  projects,
  releaseFiles,
  releases,
} from '../src/db/schema';
import { newIngestKey, newPublicId } from '../src/ids';
import { appDb, closeDbs, ownerDb, resetDb } from './helpers/db';

const orgA = randomUUID();
const orgB = randomUUID();
const SHA = 'a'.repeat(64);
const ids: Record<string, { app: string; channel: string; release: string }> = {};

/** One org with a project, app, production channel, a committed release and a row in each table. */
async function seed(orgId: string, slug: string) {
  const app = randomUUID();
  const env = randomUUID();
  const channel = randomUUID();
  const release = randomUUID();
  await withTenant(ownerDb(), orgId, async (tx) => {
    await tx
      .insert(organizations)
      .values({ id: orgId, publicId: newPublicId('org'), slug, name: slug });
    const [p] = await tx
      .insert(projects)
      .values({ publicId: newPublicId('prj'), orgId, slug: 'p', name: 'p' })
      .returning();
    await tx.insert(apps).values({
      id: app,
      publicId: newPublicId('app'),
      ingestKey: newIngestKey(),
      orgId,
      projectId: p!.id,
      slug: 'a',
      name: 'a',
      framework: 'react-native',
      platforms: ['android'],
    });
    await tx
      .insert(environments)
      .values({ id: env, publicId: newPublicId('env'), orgId, appId: app, name: 'production' });
    await tx.insert(channels).values({
      id: channel,
      publicId: newPublicId('chn'),
      orgId,
      environmentId: env,
      name: 'main',
    });
    await tx.insert(appSequences).values({ appId: app, orgId, nextSequence: 2 });
    await tx.insert(releases).values({
      id: release,
      orgId,
      appId: app,
      platform: 'android',
      runtimeVersion: '1',
      protocol: 'native-v1',
      status: 'committed',
      sequence: 0,
      createdAt: new Date(),
      expiresAt: new Date(),
      createdBy: 'user:x',
    });
    await tx.insert(releaseFiles).values({
      orgId,
      releaseId: release,
      ord: 0,
      role: 'launch',
      path: 'index.android.bundle',
      sha256: SHA,
      size: 1,
      contentType: 'application/javascript',
    });
    await tx.insert(blobs).values({ orgId, sha256: SHA, size: 1 });
    await tx.insert(deployments).values({
      orgId,
      channelId: channel,
      platform: 'android',
      runtimeVersion: '1',
      currentReleaseId: release,
    });
    await tx
      .insert(patchJobs)
      .values({ orgId, appId: app, fromSha256: SHA, toSha256: 'b'.repeat(64) });
    await tx.insert(patches).values({
      orgId,
      fromSha256: SHA,
      toSha256: 'b'.repeat(64),
      algorithm: 'bsdiff',
      patchSha256: SHA,
      size: 1,
    });
  });
  ids[orgId] = { app, channel, release };
}

const TABLES = { blobs, appSequences, releases, releaseFiles, deployments, patchJobs, patches };

beforeAll(async () => {
  await resetDb();
  await seed(orgA, 'org-a');
  await seed(orgB, 'org-b');
});

afterAll(async () => {
  await resetDb();
  await closeDbs();
});

describe('release tables under row-level security, as ota_app', () => {
  for (const [name, table] of Object.entries(TABLES)) {
    test(`${name}: tenant A sees only A's rows`, async () => {
      const rows = await withTenant(appDb(), orgA, (tx) => tx.select().from(table));
      expect(rows.length).toBe(1);
      expect((rows[0] as { orgId: string }).orgId).toBe(orgA);
    });

    test(`${name}: no ota.org_id sees nothing`, async () => {
      const rows = await appDb().select().from(table);
      expect(rows).toEqual([]);
    });
  }

  test('tenant A cannot insert a row carrying org B', async () => {
    await expect(
      withTenant(appDb(), orgA, (tx) =>
        tx.insert(blobs).values({ orgId: orgB, sha256: 'c'.repeat(64), size: 1 }),
      ),
    ).rejects.toThrow();
  });

  test('a rollout percent of 101 is refused', async () => {
    await expect(
      withTenant(appDb(), orgA, (tx) =>
        tx
          .update(deployments)
          .set({ rolloutPercent: 101 })
          .where(sql`true`),
      ),
    ).rejects.toThrow();
  });

  test('a release sequence is unique per app', async () => {
    const { app } = ids[orgA]!;
    await expect(
      withTenant(appDb(), orgA, (tx) =>
        tx.insert(releases).values({
          id: randomUUID(),
          orgId: orgA,
          appId: app,
          platform: 'android',
          runtimeVersion: '1',
          protocol: 'native-v1',
          sequence: 0,
          createdAt: new Date(),
          expiresAt: new Date(),
          createdBy: 'user:x',
        }),
      ),
    ).rejects.toThrow();
  });
});
