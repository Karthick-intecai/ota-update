import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { startTestApp, type TestApp } from './helpers/app';
import { and, eq, sql } from 'drizzle-orm';
import { withTenant } from '../src/db/client';
import { memberships, session } from '../src/db/schema';
import { closeDbs, ownerDb, resetDb } from './helpers/db';
import { auditRows } from './helpers/fixtures';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';
import { request } from './helpers/users';

let t: TestApp;
let flow: ReturnType<typeof releaseFlow>;
let A: ReleaseOrg;
let B: ReleaseOrg;

beforeAll(async () => {
  t = await startTestApp();
  flow = releaseFlow(t);
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
  A = await flow.makeReleaseOrg('acme');
  B = await flow.makeReleaseOrg('bravo');
});

const rulesUrl = (env: string) => `${A.appUrl}/environments/${env}/rules`;
const errorOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe('release rules API', () => {
  test('GET shows the defaults to any member', async () => {
    const prod = await request(t, rulesUrl('production'), { cookie: A.members.viewer.cookie });
    expect(prod.status).toBe(200);
    expect(await prod.json()).toEqual({
      releaseAccess: 'admins',
      requireApproval: false,
      releasers: [],
    });
    const staging = await request(t, rulesUrl('staging'), { cookie: A.members.viewer.cookie });
    expect(await staging.json()).toMatchObject({ releaseAccess: 'developers' });
  });

  test('the owner sets chosen developers and approval; GET reflects it; one audit row', async () => {
    const res = await request(t, rulesUrl('production'), {
      method: 'PUT',
      cookie: A.members.owner.cookie,
      body: {
        releaseAccess: 'selected',
        requireApproval: true,
        releaserIds: [A.members.developer.userId],
      },
    });
    expect(res.status).toBe(200);
    const got = (await (
      await request(t, rulesUrl('production'), { cookie: A.members.developer.cookie })
    ).json()) as { releasers: { userId: string; email: string }[] };
    expect(got).toMatchObject({ releaseAccess: 'selected', requireApproval: true });
    expect(got.releasers).toEqual([
      expect.objectContaining({ userId: A.members.developer.userId, email: 'developer@acme.com' }),
    ]);
    const rows = await auditRows(A.id, 'release_rules.changed');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.changes).toEqual({
      releaseAccess: { from: 'admins', to: 'selected' },
      requireApproval: { from: false, to: true },
      releaserIds: { from: [], to: [A.members.developer.userId] },
    });
  });

  test('an admin may change rules; a developer may not', async () => {
    const body = { releaseAccess: 'developers', requireApproval: false };
    expect(
      (
        await request(t, rulesUrl('staging'), {
          method: 'PUT',
          cookie: A.members.admin.cookie,
          body,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(t, rulesUrl('staging'), {
          method: 'PUT',
          cookie: A.members.developer.cookie,
          body,
        })
      ).status,
    ).toBe(403);
  });

  test('releaserIds must be developers of this organization', async () => {
    for (const id of [B.members.developer.userId, A.members.viewer.userId, 'nobody']) {
      const res = await request(t, rulesUrl('production'), {
        method: 'PUT',
        cookie: A.members.owner.cookie,
        body: { releaseAccess: 'selected', requireApproval: false, releaserIds: [id] },
      });
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({
        error: { code: 'validation_failed', fields: [{ path: 'releaserIds' }] },
      });
    }
  });

  test('an unknown environment or app is 404; org B cannot read org A', async () => {
    expect(
      (await request(t, `${A.appUrl}/environments/qa/rules`, { cookie: A.members.owner.cookie }))
        .status,
    ).toBe(404);
    expect(
      (await request(t, rulesUrl('production'), { cookie: B.members.owner.cookie })).status,
    ).toBe(404);
  });

  test('a stale session must sign in again', async () => {
    await ownerDb()
      .update(session)
      .set({ createdAt: sql`now() - interval '16 minutes'` })
      .where(eq(session.userId, A.members.owner.userId));
    const res = await request(t, rulesUrl('production'), {
      method: 'PUT',
      cookie: A.members.owner.cookie,
      body: { releaseAccess: 'developers', requireApproval: false },
    });
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe('reauth_required');
  });

  test('a picked developer promoted to admin no longer blocks saving the rules', async () => {
    const dev = A.members.developer.userId;
    const put = (body: object) =>
      request(t, rulesUrl('production'), { method: 'PUT', cookie: A.members.owner.cookie, body });
    expect(
      (await put({ releaseAccess: 'selected', requireApproval: false, releaserIds: [dev] })).status,
    ).toBe(200);
    await withTenant(ownerDb(), A.id, (tx) =>
      tx
        .update(memberships)
        .set({ role: 'admin' })
        .where(and(eq(memberships.orgId, A.id), eq(memberships.userId, dev))),
    );
    // The list shows only current developers.
    const got = (await (
      await request(t, rulesUrl('production'), { cookie: A.members.owner.cookie })
    ).json()) as { releasers: unknown[] };
    expect(got.releasers).toEqual([]);
    // Saving with what an older page still holds works; the stale pick is dropped.
    const res = await put({ releaseAccess: 'admins', requireApproval: true, releaserIds: [dev] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ releaseAccess: 'admins', releasers: [] });
  });
});
