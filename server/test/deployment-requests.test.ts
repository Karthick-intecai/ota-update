import { createHash, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { EnvName } from '../src/authz/principal';
import { withTenant } from '../src/db/client';
import { ciTokens, deploymentRequests, memberships, projects } from '../src/db/schema';
import { newPublicId } from '../src/ids';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, ownerDb, resetDb } from './helpers/db';
import { auditRows, bearer } from './helpers/fixtures';
import { mailpit } from './helpers/mailpit';
import { releaseFlow, type Member, type ReleaseOrg } from './helpers/release-flow';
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
  await mailpit.clear();
  A = await flow.makeReleaseOrg('acme');
  B = await flow.makeReleaseOrg('bravo');
});

interface RequestView {
  id: string;
  env: string;
  channel: string;
  platform: string;
  runtimeVersion: string;
  releaseId: string;
  rolloutPercent: number;
  status: string;
  requestedBy: { kind: string; id: string; name: string };
  reason?: string | null;
}

const depUrl = (env: EnvName = 'production') =>
  `${A.appUrl}/environments/${env}/channels/default/deployments/android/1.0.0`;
const requestsUrl = (org: ReleaseOrg = A) => `${org.appUrl}/deployment-requests`;
const errorOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

/** Production: all developers may release, and their releases need approval. */
async function approvalOn(env: EnvName = 'production') {
  const res = await request(t, `${A.appUrl}/environments/${env}/rules`, {
    method: 'PUT',
    cookie: A.members.owner.cookie,
    body: { releaseAccess: 'developers', requireApproval: true },
  });
  expect(res.status).toBe(200);
}

const deploy = (releaseId: string, who: Member, rolloutPercent = 100, env?: EnvName) =>
  request(t, depUrl(env), {
    method: 'PUT',
    cookie: who.cookie,
    body: { releaseId, rolloutPercent },
  });

async function requested(releaseId: string, who: Member = A.members.developer, rollout = 100) {
  const res = await deploy(releaseId, who, rollout);
  expect(res.status).toBe(202);
  const body = (await res.json()) as { status: string; request: RequestView; approveUrl: string };
  expect(body.status).toBe('pending_approval');
  expect(body.approveUrl).toMatch(/^https?:\/\/\S+\/o\/acme\/p\/shop\/a\/rn-app$/);
  return body.request;
}

const act = (id: string, verb: 'approve' | 'reject' | 'cancel', who: Member, body: object = {}) =>
  request(t, `${requestsUrl()}/${id}/${verb}`, { cookie: who.cookie, body });

const deployments = async () =>
  (await (
    await request(t, `${A.appUrl}/environments/production/channels/default/deployments`, {
      cookie: A.members.viewer.cookie,
    })
  ).json()) as { currentReleaseId: string; rolloutPercent: number }[];

/** A CI token of A's `shop` project with publish on production. */
async function shopCiToken(): Promise<string> {
  const token = `ota_ci_${randomBytes(32).toString('base64url')}`;
  await withTenant(appDb(), A.id, async (tx) => {
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.slug, 'shop'));
    await tx.insert(ciTokens).values({
      publicId: newPublicId('cit'),
      orgId: A.id,
      projectId: project!.id,
      name: 'github-actions',
      tokenHash: createHash('sha256').update(token).digest('hex'),
      tokenPrefix: token.slice(0, 8),
      scopes: [{ env: 'production', actions: ['read', 'publish'] }],
      createdBy: A.members.owner.userId,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
  });
  return token;
}

describe('deployments that need approval', () => {
  test('a developer deploy waits: 202, nothing live, an audit row, the owner is emailed', async () => {
    await approvalOn();
    const r = await flow.publish(A);
    const req = await requested(r.id, A.members.developer, 25);
    expect(req).toMatchObject({
      env: 'production',
      channel: 'default',
      platform: 'android',
      runtimeVersion: '1.0.0',
      releaseId: r.id,
      rolloutPercent: 25,
      status: 'pending',
      requestedBy: { kind: 'user', id: A.members.developer.userId },
    });
    expect(await deployments()).toEqual([]);
    expect(await auditRows(A.id, 'deployment.requested')).toHaveLength(1);
    const mail = await mailpit.latestTo('owner@acme.com');
    expect(mail.subject).toBe('Release waiting for approval: rn-app → production');
    expect(mail.text).toContain(`/o/acme/p/shop/a/rn-app`);
    expect(await mailpit.latestTo('admin@acme.com')).toBeTruthy();
  });

  test('a CI token deploy waits too', async () => {
    await approvalOn();
    const r = await flow.publish(A);
    const token = await shopCiToken();
    const res = await request(t, depUrl(), {
      method: 'PUT',
      headers: bearer(token),
      body: { releaseId: r.id },
    });
    expect(res.status).toBe(202);
    expect(((await res.json()) as { request: RequestView }).request.requestedBy).toMatchObject({
      kind: 'ci',
      name: 'github-actions',
    });
    expect(await deployments()).toEqual([]);
  });

  test('an admin deploy goes live at once', async () => {
    await approvalOn();
    const r = await flow.publish(A);
    expect((await deploy(r.id, A.members.admin)).status).toBe(200);
    expect(await deployments()).toMatchObject([{ currentReleaseId: r.id }]);
  });

  test('without approval a developer deploy goes live (all developers may release)', async () => {
    const rules = await request(t, `${A.appUrl}/environments/production/rules`, {
      method: 'PUT',
      cookie: A.members.owner.cookie,
      body: { releaseAccess: 'developers', requireApproval: false },
    });
    expect(rules.status).toBe(200);
    const r = await flow.publish(A);
    expect((await deploy(r.id, A.members.developer)).status).toBe(200);
  });

  test('the owner approves: live with the requested release and rollout; requester emailed', async () => {
    await approvalOn();
    const r = await flow.publish(A);
    const req = await requested(r.id, A.members.developer, 25);
    const res = await act(req.id, 'approve', A.members.owner);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ currentReleaseId: r.id, rolloutPercent: 25 });
    expect(await deployments()).toMatchObject([{ currentReleaseId: r.id, rolloutPercent: 25 }]);
    expect(await auditRows(A.id, 'deployment.approved')).toHaveLength(1);
    expect((await mailpit.latestTo('developer@acme.com')).subject).toBe(
      'Release approved: rn-app → production',
    );
    const list = (await (
      await request(t, `${requestsUrl()}?status=all`, { cookie: A.members.viewer.cookie })
    ).json()) as RequestView[];
    expect(list[0]).toMatchObject({ id: req.id, status: 'approved' });
  });

  test('a developer cannot approve; nobody approves their own request', async () => {
    await approvalOn();
    const r = await flow.publish(A);
    const req = await requested(r.id);
    expect((await act(req.id, 'approve', A.members.developer)).status).toBe(403);
    // The requester is later made an admin: still not their own approver.
    await withTenant(ownerDb(), A.id, (tx) =>
      tx
        .update(memberships)
        .set({ role: 'admin' })
        .where(
          and(eq(memberships.orgId, A.id), eq(memberships.userId, A.members.developer.userId)),
        ),
    );
    const own = await act(req.id, 'approve', A.members.developer);
    expect(own.status).toBe(403);
    expect(await errorOf(own)).toBe('self_approval');
  });

  test('a newer request replaces the older; approving the older is 409 and changes nothing', async () => {
    await approvalOn();
    const r1 = await flow.publish(A);
    const r2 = await flow.publish(A);
    const old = await requested(r1.id);
    await requested(r2.id);
    const res = await act(old.id, 'approve', A.members.owner);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe('request_not_pending');
    expect(await deployments()).toEqual([]);
    const pending = (await (
      await request(t, requestsUrl(), { cookie: A.members.viewer.cookie })
    ).json()) as RequestView[];
    expect(pending.map((p) => p.releaseId)).toEqual([r2.id]);
  });

  test('an expired request is shown as expired and cannot be approved', async () => {
    await approvalOn();
    const r = await flow.publish(A);
    const req = await requested(r.id);
    await withTenant(ownerDb(), A.id, (tx) =>
      tx
        .update(deploymentRequests)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(deploymentRequests.id, req.id)),
    );
    const res = await act(req.id, 'approve', A.members.owner);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe('request_not_pending');
    const all = (await (
      await request(t, `${requestsUrl()}?status=all`, { cookie: A.members.viewer.cookie })
    ).json()) as RequestView[];
    expect(all[0]).toMatchObject({ id: req.id, status: 'expired' });
    const pending = (await (
      await request(t, requestsUrl(), { cookie: A.members.viewer.cookie })
    ).json()) as RequestView[];
    expect(pending).toEqual([]);
  });

  test('reject with a reason; the requester is emailed; nothing live', async () => {
    await approvalOn();
    const r = await flow.publish(A);
    const req = await requested(r.id);
    const res = await act(req.id, 'reject', A.members.admin, { reason: 'Wait for QA.' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'rejected', reason: 'Wait for QA.' });
    expect(await deployments()).toEqual([]);
    const mail = await mailpit.latestTo('developer@acme.com');
    expect(mail.subject).toBe('Release rejected: rn-app → production');
    expect(mail.text).toContain('Wait for QA.');
    expect((await act(req.id, 'approve', A.members.owner)).status).toBe(409);
  });

  test('the requester may cancel; someone else may not', async () => {
    await approvalOn();
    const r = await flow.publish(A);
    const req = await requested(r.id);
    expect((await act(req.id, 'cancel', A.members.admin)).status).toBe(403);
    const res = await act(req.id, 'cancel', A.members.developer);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'cancelled' });
    expect(await auditRows(A.id, 'deployment.request_cancelled')).toHaveLength(1);
  });

  test('rollout changes, pause and rollback never wait for approval', async () => {
    const r = await flow.publish(A);
    expect((await deploy(r.id, A.members.admin)).status).toBe(200);
    await approvalOn();
    const dev = A.members.developer;
    expect(
      (
        await request(t, depUrl(), {
          method: 'PATCH',
          cookie: dev.cookie,
          body: { rolloutPercent: 50 },
        })
      ).status,
    ).toBe(200);
    expect(
      (await request(t, `${depUrl()}/rollback`, { cookie: dev.cookie, body: {} })).status,
    ).toBe(200);
  });

  test('organization B cannot see or decide organization A\u2019s requests', async () => {
    await approvalOn();
    const r = await flow.publish(A);
    const req = await requested(r.id);
    expect((await request(t, requestsUrl(), { cookie: B.members.owner.cookie })).status).toBe(404);
    for (const verb of ['approve', 'reject'] as const) {
      const res = await request(t, `${requestsUrl()}/${req.id}/${verb}`, {
        cookie: B.members.owner.cookie,
        body: {},
      });
      expect(res.status).toBe(404);
    }
    // B's own app path with A's request id: not found either.
    const res = await request(t, `${requestsUrl(B)}/${req.id}/approve`, {
      cookie: B.members.owner.cookie,
      body: {},
    });
    expect(res.status).toBe(404);
  });

  test('two deploys of the same target at once both wait; one request stays pending', async () => {
    await approvalOn();
    const r = await flow.publish(A);
    const results = await Promise.all(
      Array.from({ length: 4 }, () => deploy(r.id, A.members.developer)),
    );
    expect(results.map((x) => x.status)).toEqual([202, 202, 202, 202]);
    const pending = (await (
      await request(t, requestsUrl(), { cookie: A.members.viewer.cookie })
    ).json()) as RequestView[];
    expect(pending).toHaveLength(1);
  });
});
