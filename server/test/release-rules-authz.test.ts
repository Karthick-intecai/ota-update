import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { EnvName } from '../src/authz/principal';
import { withTenant } from '../src/db/client';
import type { ReleaseAccess } from '../src/db/definer';
import { apps, environmentReleasers, environments, memberships } from '../src/db/schema';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, ownerDb, resetDb } from './helpers/db';
import { releaseFlow, type Member, type ReleaseOrg } from './helpers/release-flow';
import { request } from './helpers/users';

let t: TestApp;
let flow: ReturnType<typeof releaseFlow>;
let A: ReleaseOrg;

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
});

/** Sets an environment's release access (and picked developers) directly, as ota_owner. */
async function setRule(env: EnvName, releaseAccess: ReleaseAccess, picked: string[] = []) {
  await withTenant(ownerDb(), A.id, async (tx) => {
    const [row] = await tx
      .select({ id: environments.id })
      .from(environments)
      .innerJoin(apps, eq(apps.id, environments.appId))
      .where(and(eq(apps.slug, 'rn-app'), eq(environments.name, env)));
    await tx.update(environments).set({ releaseAccess }).where(eq(environments.id, row!.id));
    await tx.delete(environmentReleasers).where(eq(environmentReleasers.environmentId, row!.id));
    for (const userId of picked) {
      await tx.insert(environmentReleasers).values({ orgId: A.id, environmentId: row!.id, userId });
    }
  });
}

const depUrl = (env: EnvName) =>
  `${A.appUrl}/environments/${env}/channels/default/deployments/android/1.0.0`;
const put = (env: EnvName, releaseId: string, who: Member) =>
  request(t, depUrl(env), { method: 'PUT', cookie: who.cookie, body: { releaseId } });

describe('who can release', () => {
  test('a new app: developers release to staging, not to production', async () => {
    const r = await flow.publish(A);
    expect((await put('staging', r.id, A.members.developer)).status).toBe(200);
    expect((await put('production', r.id, A.members.developer)).status).toBe(403);
    expect((await put('production', r.id, A.members.admin)).status).toBe(200);
  });

  test('production set to all developers: a developer releases there', async () => {
    const r = await flow.publish(A);
    await setRule('production', 'developers');
    expect((await put('production', r.id, A.members.developer)).status).toBe(200);
  });

  test('staging set to admins: a developer is refused there, an admin is not', async () => {
    const r = await flow.publish(A);
    await setRule('staging', 'admins');
    expect((await put('staging', r.id, A.members.developer)).status).toBe(403);
    expect((await put('staging', r.id, A.members.admin)).status).toBe(200);
  });

  test('chosen developers: only a picked developer releases', async () => {
    const r = await flow.publish(A);
    await setRule('production', 'selected');
    expect((await put('production', r.id, A.members.developer)).status).toBe(403);
    await setRule('production', 'selected', [A.members.developer.userId]);
    expect((await put('production', r.id, A.members.developer)).status).toBe(200);
  });

  test('a picked developer demoted to viewer can no longer release, roll out or roll back', async () => {
    const r = await flow.publish(A);
    await setRule('production', 'selected', [A.members.developer.userId]);
    expect((await put('production', r.id, A.members.developer)).status).toBe(200);
    await withTenant(ownerDb(), A.id, (tx) =>
      tx
        .update(memberships)
        .set({ role: 'viewer' })
        .where(eq(memberships.userId, A.members.developer.userId)),
    );
    const who = A.members.developer;
    expect((await put('production', r.id, who)).status).toBe(403);
    expect(
      (
        await request(t, depUrl('production'), {
          method: 'PATCH',
          cookie: who.cookie,
          body: { rolloutPercent: 50 },
        })
      ).status,
    ).toBe(403);
    expect(
      (await request(t, `${depUrl('production')}/rollback`, { cookie: who.cookie, body: {} }))
        .status,
    ).toBe(403);
  });

  test('a viewer never releases, even where all developers may', async () => {
    const r = await flow.publish(A);
    await setRule('production', 'developers');
    expect((await put('production', r.id, A.members.viewer)).status).toBe(403);
  });
});
