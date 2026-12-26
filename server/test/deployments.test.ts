import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { EnvName } from '../src/authz/principal';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, resetDb } from './helpers/db';
import { auditRows, bearer, makeCiToken } from './helpers/fixtures';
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

const depUrl = (env: EnvName, platform = 'android', runtime = '1.0.0') =>
  `${A.appUrl}/environments/${env}/channels/default/deployments/${platform}/${runtime}`;

const put = (
  env: EnvName,
  body: object,
  who: Member = A.members.admin,
  platform?: string,
  runtime?: string,
) => request(t, depUrl(env, platform, runtime), { method: 'PUT', cookie: who.cookie, body });
const patch = (env: EnvName, body: object, who: Member = A.members.admin) =>
  request(t, depUrl(env), { method: 'PATCH', cookie: who.cookie, body });
const rollback = (env: EnvName, who: Member = A.members.admin) =>
  request(t, `${depUrl(env)}/rollback`, { cookie: who.cookie, body: {} });

const errorOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

interface View {
  platform: string;
  runtimeVersion: string;
  currentReleaseId: string;
  previousReleaseId: string | null;
  rolloutPercent: number;
  paused: boolean;
  rolledBackAt: string | null;
}

describe('deployments', () => {
  test('deploy sets current and keeps the old one as previous', async () => {
    const r1 = await flow.publish(A);
    const r2 = await flow.publish(A);
    let res = await put('production', { releaseId: r1.id });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      currentReleaseId: r1.id,
      previousReleaseId: null,
      rolloutPercent: 100,
      paused: false,
    });
    res = await put('production', { releaseId: r2.id, rolloutPercent: 10 });
    expect(await res.json()).toMatchObject({
      currentReleaseId: r2.id,
      previousReleaseId: r1.id,
      rolloutPercent: 10,
    });
    const list = (await (
      await request(t, `${A.appUrl}/environments/production/channels/default/deployments`, {
        cookie: A.members.viewer.cookie,
      })
    ).json()) as View[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      platform: 'android',
      runtimeVersion: '1.0.0',
      currentReleaseId: r2.id,
    });
  });

  test('redeploying the current release only changes the rollout', async () => {
    const r1 = await flow.publish(A);
    const r2 = await flow.publish(A);
    await put('production', { releaseId: r1.id });
    await put('production', { releaseId: r2.id, rolloutPercent: 10 });
    const res = await put('production', { releaseId: r2.id, rolloutPercent: 50 });
    expect(await res.json()).toMatchObject({
      currentReleaseId: r2.id,
      previousReleaseId: r1.id,
      rolloutPercent: 50,
    });
  });

  test('refuses a draft, another runtime, another platform, or another app’s release (422 release_not_deployable)', async () => {
    const draftId = await flow.openDraft(A);
    const otherRuntime = await flow.publish(A, { runtimeVersion: '2.0.0' });
    const ios = await flow.publish(A, { platform: 'ios' });
    const B = await flow.makeReleaseOrg('beta');
    const foreign = await flow.publish(B);
    for (const releaseId of [draftId, otherRuntime.id, ios.id, foreign.id]) {
      const res = await put('production', { releaseId });
      expect(res.status, releaseId).toBe(422);
      expect(await errorOf(res)).toBe('release_not_deployable');
    }
    const bad = await put('production', { releaseId: 'not-a-uuid' });
    expect(bad.status).toBe(422);
  });

  test('PATCH 50 then paused true round-trips; PATCH with nothing is 422; PATCH with no deployment is 404', async () => {
    expect((await patch('production', { rolloutPercent: 50 })).status).toBe(404);
    const r1 = await flow.publish(A);
    await put('production', { releaseId: r1.id });
    expect(await (await patch('production', { rolloutPercent: 50 })).json()).toMatchObject({
      rolloutPercent: 50,
      paused: false,
    });
    expect(await (await patch('production', { paused: true })).json()).toMatchObject({
      rolloutPercent: 50,
      paused: true,
    });
    expect((await patch('production', {})).status).toBe(422);
    expect((await patch('production', { rolloutPercent: 101 })).status).toBe(422);
  });

  test('rollback then redeploying the same release → 409 superseded_by_rollback', async () => {
    const r1 = await flow.publish(A);
    await put('production', { releaseId: r1.id });
    const rb = await rollback('production');
    expect(rb.status).toBe(200);
    expect(((await rb.json()) as View).rolledBackAt).not.toBeNull();
    const res = await put('production', { releaseId: r1.id });
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe('superseded_by_rollback');
  });

  test('rollback then a newer release deploys and clears rolledBackAt', async () => {
    const r1 = await flow.publish(A);
    await put('production', { releaseId: r1.id });
    await rollback('production');
    const r2 = await flow.publish(A);
    const res = await put('production', { releaseId: r2.id });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      currentReleaseId: r2.id,
      rolledBackAt: null,
      paused: false,
    });
  });

  test('rollback, then a newer release, then the rolled-back release again → 409 superseded_by_rollback', async () => {
    const r1 = await flow.publish(A);
    await put('production', { releaseId: r1.id });
    await rollback('production');
    const r2 = await flow.publish(A);
    expect((await put('production', { releaseId: r2.id })).status).toBe(200);
    const res = await put('production', { releaseId: r1.id });
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe('superseded_by_rollback');
  });

  test('rollback with nothing deployed → 409 nothing_to_roll_back', async () => {
    const res = await rollback('production');
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe('nothing_to_roll_back');
  });

  test('rollback in staging does not block deploying that release to production', async () => {
    const r1 = await flow.publish(A);
    await put('staging', { releaseId: r1.id });
    await rollback('staging');
    expect((await put('production', { releaseId: r1.id })).status).toBe(200);
  });

  test('a developer may deploy to staging but gets 403 on production; admin may', async () => {
    const r1 = await flow.publish(A);
    expect((await put('staging', { releaseId: r1.id }, A.members.developer)).status).toBe(200);
    expect((await put('production', { releaseId: r1.id }, A.members.developer)).status).toBe(403);
    expect((await rollback('production', A.members.developer)).status).toBe(403);
    expect((await put('production', { releaseId: r1.id }, A.members.admin)).status).toBe(200);
  });

  test('a CI token with publish on staging only gets 403 on production', async () => {
    const r1 = await flow.publish(A);
    const token = await makeCiToken(A.id, A.members.owner.userId, [
      { env: 'staging', actions: ['read', 'publish'] },
    ]);
    const res = await request(t, depUrl('production'), {
      method: 'PUT',
      headers: bearer(token),
      body: { releaseId: r1.id },
    });
    expect(res.status).toBe(403);
  });

  test('an unknown channel is 404', async () => {
    const r1 = await flow.publish(A);
    const res = await request(
      t,
      `${A.appUrl}/environments/production/channels/nope/deployments/android/1.0.0`,
      { method: 'PUT', cookie: A.members.admin.cookie, body: { releaseId: r1.id } },
    );
    expect(res.status).toBe(404);
  });

  test('each change writes its audit row', async () => {
    const r1 = await flow.publish(A);
    await put('production', { releaseId: r1.id });
    await patch('production', { rolloutPercent: 20 });
    await rollback('production');
    expect(await auditRows(A.id, 'deployment.set')).toHaveLength(1);
    expect(await auditRows(A.id, 'deployment.update')).toHaveLength(1);
    expect(await auditRows(A.id, 'deployment.rollback')).toHaveLength(1);
  });
});
