import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { withTenant } from '../src/db/client';
import { invitations } from '../src/db/schema';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, resetDb } from './helpers/db';
import {
  FAKE_PROVIDER_ENV,
  fakeProviders,
  oauthSignIn,
  type FakeProviders,
} from './helpers/fake-providers';
import { addMember, auditRows, makeOrg, makeUser, membersOf } from './helpers/fixtures';
import { mailpit } from './helpers/mailpit';
import { request } from './helpers/users';

let t: TestApp;
let fake: FakeProviders;

beforeAll(async () => {
  fake = fakeProviders();
  t = await startTestApp(FAKE_PROVIDER_ENV);
});

afterAll(async () => {
  await t?.close();
  fake?.close();
  await closeDbs();
});

let orgId: string;
let owner: { userId: string; cookie: string };
let admin: { userId: string; cookie: string };

beforeEach(async () => {
  await resetDb();
  await mailpit.clear();
  owner = await makeUser(t, 'owner@acme.com');
  admin = await makeUser(t, 'admin@acme.com');
  orgId = await makeOrg(owner.userId, 'acme');
  await addMember(orgId, admin.userId, 'admin');
});

const errorCode = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

function invite(cookie: string, email: string, role = 'developer'): Promise<Response> {
  return request(t, '/v1/orgs/acme/invitations', { cookie, body: { email, role } });
}

/** The token in the newest invitation email to `email`, from its `/invite/<token>` link. */
async function emailedToken(email: string): Promise<string> {
  const mail = await mailpit.latestTo(email);
  const link = mailpit.linkIn(mail.text, '/invite/');
  expect(link.startsWith(`${t.config.dashboardUrl}/invite/`)).toBe(true);
  return decodeURIComponent(link.slice(link.lastIndexOf('/') + 1));
}

/** Invites `email` as a developer and returns the emailed token and the invitation's public ID. */
async function invited(email: string, role = 'developer'): Promise<{ token: string; id: string }> {
  const res = await invite(admin.cookie, email, role);
  expect(res.status).toBe(201);
  const { id } = (await res.json()) as { id: string };
  return { token: await emailedToken(email), id };
}

const accept = (token: string, cookie: string) =>
  request(t, `/v1/invitations/${encodeURIComponent(token)}/accept`, { cookie, method: 'POST' });

const preview = (token: string) => request(t, `/v1/invitations/${encodeURIComponent(token)}`);

describe('sending invitations', () => {
  test('an admin invites " New@X.com ": the email goes to new@x.com with a dashboard link', async () => {
    const res = await invite(admin.cookie, ' New@X.com ');
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      id: expect.stringMatching(/^inv_[a-z2-7]{26}$/),
      email: 'new@x.com',
      role: 'developer',
      mailed: true,
    });

    const token = await emailedToken('new@x.com');
    const [row] = await withTenant(appDb(), orgId, (tx) =>
      tx
        .select()
        .from(invitations)
        .where(eq(invitations.publicId, body.id as string)),
    );
    expect(row).toMatchObject({ email: 'new@x.com', role: 'developer', invitedBy: admin.userId });
    // Only the SHA-256 of the token is stored.
    expect(row!.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    const days = (row!.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThanOrEqual(7);

    expect((await auditRows(orgId, 'invitation.created'))[0]).toMatchObject({
      targetType: 'invitation',
      targetId: body.id,
      changes: { email: { to: 'new@x.com' }, role: { to: 'developer' } },
    });

    const list = await request(t, '/v1/orgs/acme/invitations', { cookie: admin.cookie });
    expect(await list.json()).toEqual([
      expect.objectContaining({ id: body.id, email: 'new@x.com', role: 'developer' }),
    ]);
  });

  test('a developer inviting is 403', async () => {
    const dev = await makeUser(t, 'dev@acme.com');
    await addMember(orgId, dev.userId, 'developer');
    expect((await invite(dev.cookie, 'x@x.com')).status).toBe(403);
  });

  test('role owner is 422', async () => {
    const res = await invite(owner.cookie, 'x@x.com', 'owner');
    expect(res.status).toBe(422);
    expect(await errorCode(res)).toBe('validation_failed');
  });

  test('inviting an admin needs an owner', async () => {
    expect((await invite(admin.cookie, 'boss@x.com', 'admin')).status).toBe(403);
    expect((await invite(owner.cookie, 'boss@x.com', 'admin')).status).toBe(201);
  });

  test('inviting an existing member, or an email with a pending invitation, is 409', async () => {
    const member = await invite(owner.cookie, ' Admin@Acme.com ');
    expect(member.status).toBe(409);
    expect(await errorCode(member)).toBe('conflict');

    await invited('twice@x.com');
    expect((await invite(owner.cookie, 'TWICE@x.com')).status).toBe(409);
  });

  test('resending mails a new link; the old one stops working', async () => {
    const { token: first, id } = await invited('again@x.com');
    const res = await request(t, `/v1/orgs/acme/invitations/${id}/resend`, {
      method: 'POST',
      cookie: admin.cookie,
    });
    expect(res.status).toBe(200);
    expect(await mailpit.countTo('again@x.com')).toBe(2);
    const second = await emailedToken('again@x.com');
    expect(second).not.toBe(first);
    expect((await preview(first)).status).toBe(404);
    expect((await preview(second)).status).toBe(200);
    expect(await auditRows(orgId, 'invitation.resent')).toHaveLength(1);
  });
});

/** A local TCP port nothing listens on, so connecting to it is refused at once. */
function closedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

describe('when the invitation email cannot be sent (final review, finding 3)', () => {
  test('create is 201 with mailed: false and keeps the invitation; resend mails it later', async () => {
    const noMail = await startTestApp({
      ...FAKE_PROVIDER_ENV,
      SMTP_URL: `smtp://127.0.0.1:${await closedPort()}`,
    });
    let id: string;
    try {
      const res = await request(noMail, '/v1/orgs/acme/invitations', {
        cookie: admin.cookie,
        body: { email: 'new@x.com', role: 'developer' },
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { id: string; mailed: boolean };
      expect(body).toMatchObject({ email: 'new@x.com', role: 'developer', mailed: false });
      id = body.id;
      expect(await auditRows(orgId, 'invitation.created')).toHaveLength(1);

      const resent = await request(noMail, `/v1/orgs/acme/invitations/${id}/resend`, {
        method: 'POST',
        cookie: admin.cookie,
      });
      expect(resent.status).toBe(200);
      expect(await resent.json()).toMatchObject({ id, mailed: false });
    } finally {
      await noMail.close();
    }

    // With the mail server reachable again, resend mails a link that works.
    const resent = await request(t, `/v1/orgs/acme/invitations/${id}/resend`, {
      method: 'POST',
      cookie: admin.cookie,
    });
    expect(resent.status).toBe(200);
    expect(await resent.json()).toMatchObject({ id, mailed: true });
    expect((await preview(await emailedToken('new@x.com'))).status).toBe(200);
  });
});

describe('accepting invitations', () => {
  test('a user who signed up with new@x.com through GitHub accepts: member with the role', async () => {
    const { token, id } = await invited(' New@X.com ', 'viewer');

    const shown = await preview(token);
    expect(shown.status).toBe(200);
    expect(await shown.json()).toEqual({ orgName: 'acme', role: 'viewer', email: 'new@x.com' });

    fake.setNextUser('github', {
      sub: '777',
      email: 'new@x.com',
      emailVerified: true,
      name: 'New',
    });
    const github = await oauthSignIn(t, 'github');
    expect(github.cookie).not.toBe('');

    const res = await accept(token, github.cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ org: { slug: 'acme', name: 'acme' }, role: 'viewer' });
    expect(await membersOf(orgId)).toContainEqual({ userId: github.userId, role: 'viewer' });
    expect((await auditRows(orgId, 'invitation.accepted'))[0]).toMatchObject({
      actor: { type: 'user', userId: github.userId },
      targetType: 'invitation',
      targetId: id,
    });

    // Single use: the same token again is 404, and so is the preview.
    expect((await accept(token, github.cookie)).status).toBe(404);
    expect((await preview(token)).status).toBe(404);
  });

  test('an account email in mixed case accepts an invitation to its lowercase form (final review finding 7)', async () => {
    const { token } = await invited(' MiXed@X.com ', 'viewer');
    // A user row whose stored email is not lowercase (written directly: sign-ups lowercase it).
    const mixed = await makeUser(t, 'Mixed@X.COM');
    const res = await accept(token, mixed.cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ org: { slug: 'acme', name: 'acme' }, role: 'viewer' });
    expect(await membersOf(orgId)).toContainEqual({ userId: mixed.userId, role: 'viewer' });
  });

  test('a user with another email gets 404 and no membership', async () => {
    const { token } = await invited('new@x.com');
    const other = await makeUser(t, 'other@x.com');
    const res = await accept(token, other.cookie);
    expect(res.status).toBe(404);
    expect(await errorCode(res)).toBe('not_found');
    expect((await membersOf(orgId)).map((m) => m.userId)).not.toContain(other.userId);
  });

  test('a revoked invitation is 404', async () => {
    const { token, id } = await invited('new@x.com');
    const revoke = await request(t, `/v1/orgs/acme/invitations/${id}`, {
      method: 'DELETE',
      cookie: admin.cookie,
    });
    expect(revoke.status).toBe(204);
    expect(await auditRows(orgId, 'invitation.revoked')).toHaveLength(1);

    const invitee = await makeUser(t, 'new@x.com');
    expect((await accept(token, invitee.cookie)).status).toBe(404);
    expect((await preview(token)).status).toBe(404);
    expect(
      await request(t, '/v1/orgs/acme/invitations', { cookie: admin.cookie }).then((r) => r.json()),
    ).toEqual([]);
  });

  test('an invitation 8 days old is 404', async () => {
    const { token, id } = await invited('new@x.com');
    await withTenant(appDb(), orgId, (tx) =>
      tx
        .update(invitations)
        .set({
          createdAt: sql`now() - interval '8 days'`,
          expiresAt: sql`now() - interval '1 day'`,
        })
        .where(eq(invitations.publicId, id)),
    );
    const invitee = await makeUser(t, 'new@x.com');
    expect((await accept(token, invitee.cookie)).status).toBe(404);
    expect((await preview(token)).status).toBe(404);
    expect((await membersOf(orgId)).map((m) => m.userId)).not.toContain(invitee.userId);
  });

  test('an invitee who is already a member gets 409 and nothing changes', async () => {
    const { token } = await invited('new@x.com');
    const invitee = await makeUser(t, 'new@x.com');
    await addMember(orgId, invitee.userId, 'admin');

    const res = await accept(token, invitee.cookie);
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe('conflict');
    expect(await membersOf(orgId)).toContainEqual({ userId: invitee.userId, role: 'admin' });
    expect(await auditRows(orgId, 'invitation.accepted')).toHaveLength(0);
  });

  test('an unknown or malformed token is 404', async () => {
    const invitee = await makeUser(t, 'new@x.com');
    for (const token of ['nope', 'a.b', `${'A'.repeat(22)}.${'B'.repeat(43)}`]) {
      expect((await preview(token)).status, token).toBe(404);
      expect((await accept(token, invitee.cookie)).status, token).toBe(404);
    }
  });
});
