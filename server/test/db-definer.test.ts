import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { withTenant, withTx } from '../src/db/client';
import {
  acceptInvitation,
  auditMirrorSecurityEvent,
  createOrg,
  envReleaseRule,
  memberOrgs,
  resolveCiToken,
  resolveMembership,
} from '../src/db/definer';
import {
  apps,
  auditEvents,
  ciTokens,
  environmentReleasers,
  environments,
  invitations,
  memberships,
  organizations,
  projects,
  user,
} from '../src/db/schema';
import { newIngestKey, newPublicId } from '../src/ids';
import { appDb, closeDbs, ownerDb, resetDb } from './helpers/db';

// Org A: u1 owner, u4 admin. Org B: u2 developer, u4 viewer. u3 belongs to no organization.
const orgA = randomUUID();
const orgB = randomUUID();
const u1 = 'user-1';
const u2 = 'user-2';
const u3 = 'user-3';
const u4 = 'user-4';
let orgAPublicId: string;
let bProjectId: string;

const hash = (): string => randomBytes(32).toString('hex');
const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number): Date => new Date(Date.now() + days * DAY);

async function seedUser(id: string): Promise<void> {
  await withTx(ownerDb(), (tx) =>
    tx.insert(user).values({ id, name: id, email: `${id}@example.com`, emailVerified: true }),
  );
}

async function seedOrg(
  orgId: string,
  slug: string,
  members: { userId: string; role: string }[],
): Promise<{ publicId: string; projectId: string }> {
  const publicId = newPublicId('org');
  const projectId = await withTenant(ownerDb(), orgId, async (tx) => {
    await tx.insert(organizations).values({ id: orgId, publicId, slug, name: `Org ${slug}` });
    await tx.insert(memberships).values(members.map((m) => ({ orgId, ...m })));
    const [project] = await tx
      .insert(projects)
      .values({ publicId: newPublicId('prj'), orgId, slug: `${slug}-shop`, name: 'Shop' })
      .returning({ id: projects.id });
    return project!.id;
  });
  return { publicId, projectId };
}

/** An invitation as ota_owner inside its tenant; returns the token hash. */
async function seedInvitation(
  orgId: string,
  email: string,
  overrides: Partial<typeof invitations.$inferInsert> = {},
): Promise<string> {
  const tokenHash = hash();
  await withTenant(ownerDb(), orgId, (tx) =>
    tx.insert(invitations).values({
      publicId: newPublicId('inv'),
      orgId,
      email,
      role: 'viewer',
      tokenHash,
      invitedBy: orgId === orgA ? u1 : u2,
      expiresAt: inDays(7),
      ...overrides,
    }),
  );
  return tokenHash;
}

async function invitationState(orgId: string, tokenHash: string): Promise<Date | null> {
  const [row] = await withTenant(ownerDb(), orgId, (tx) =>
    tx
      .select({ acceptedAt: invitations.acceptedAt })
      .from(invitations)
      .where(and(eq(invitations.orgId, orgId), eq(invitations.tokenHash, tokenHash))),
  );
  return row!.acceptedAt;
}

// ota_owner reads organizations, memberships, invitations and ci_tokens across organizations
// (the definer_select policies), so these helpers filter by org themselves.
async function membersOf(orgId: string): Promise<{ userId: string; role: string }[]> {
  return withTenant(ownerDb(), orgId, (tx) =>
    tx
      .select({ userId: memberships.userId, role: memberships.role })
      .from(memberships)
      .where(eq(memberships.orgId, orgId))
      .orderBy(memberships.userId),
  );
}

async function auditRows(orgId: string) {
  return withTenant(ownerDb(), orgId, (tx) =>
    tx
      .select({
        orgId: auditEvents.orgId,
        actor: auditEvents.actor,
        action: auditEvents.action,
        targetType: auditEvents.targetType,
        targetId: auditEvents.targetId,
        changes: auditEvents.changes,
        ip: auditEvents.ip,
        userAgent: auditEvents.userAgent,
      })
      .from(auditEvents)
      .where(eq(auditEvents.orgId, orgId)),
  );
}

/** The Postgres error code a promise rejects with (drizzle wraps the pg error as `cause`). */
async function pgCode(p: Promise<unknown>): Promise<string | undefined> {
  const err = (await p.then(
    () => undefined,
    (e: unknown) => e,
  )) as { code?: string; cause?: { code?: string } } | undefined;
  return err?.code ?? err?.cause?.code;
}

beforeEach(async () => {
  await resetDb();
  for (const id of [u1, u2, u3, u4]) await seedUser(id);
  ({ publicId: orgAPublicId } = await seedOrg(orgA, 'org-a', [
    { userId: u1, role: 'owner' },
    { userId: u4, role: 'admin' },
  ]));
  ({ projectId: bProjectId } = await seedOrg(orgB, 'org-b', [
    { userId: u2, role: 'developer' },
    { userId: u4, role: 'viewer' },
  ]));
});

afterAll(async () => {
  await resetDb();
  await closeDbs();
});

describe('resolveMembership', () => {
  test('returns the org and role of a member', async () => {
    expect(await resolveMembership(appDb(), 'org-a', u1)).toMatchObject({
      orgId: orgA,
      role: 'owner',
      requireTwoFactor: false,
    });
    expect(await resolveMembership(appDb(), 'org-b', u2)).toMatchObject({
      orgId: orgB,
      role: 'developer',
      requireTwoFactor: false,
    });
  });

  test('is null for an organization the user is not in, or that does not exist', async () => {
    expect(await resolveMembership(appDb(), 'org-b', u1)).toBeNull();
    expect(await resolveMembership(appDb(), 'org-a', u2)).toBeNull();
    expect(await resolveMembership(appDb(), 'org-a', u3)).toBeNull();
    expect(await resolveMembership(appDb(), 'no-such-org', u1)).toBeNull();
  });
});

describe('memberOrgs', () => {
  test('lists only the organizations the user belongs to', async () => {
    expect(await memberOrgs(appDb(), u1)).toEqual([
      { orgId: orgA, publicId: orgAPublicId, slug: 'org-a', name: 'Org org-a', role: 'owner' },
    ]);
    const u4Orgs = await memberOrgs(appDb(), u4);
    expect(u4Orgs.map((o) => [o.slug, o.role])).toEqual([
      ['org-a', 'admin'],
      ['org-b', 'viewer'],
    ]);
  });

  test('is empty for a user with no memberships or an unknown user', async () => {
    expect(await memberOrgs(appDb(), u3)).toEqual([]);
    expect(await memberOrgs(appDb(), 'nobody')).toEqual([]);
  });
});

describe('resolveCiToken', () => {
  async function seedCiToken(revokedAt: Date | null = null): Promise<{ id: string; hash: string }> {
    const tokenHash = hash();
    const [row] = await withTenant(ownerDb(), orgB, (tx) =>
      tx
        .insert(ciTokens)
        .values({
          publicId: newPublicId('cit'),
          orgId: orgB,
          projectId: bProjectId,
          name: 'ci',
          tokenHash,
          tokenPrefix: 'ota_ci_x',
          scopes: { environments: ['staging'], actions: ['release.publish'] },
          createdBy: u2,
          expiresAt: inDays(30),
          revokedAt,
        })
        .returning({ id: ciTokens.id }),
    );
    return { id: row!.id, hash: tokenHash };
  }

  test('finds a token by its hash, with its org, project, scopes and validity', async () => {
    const token = await seedCiToken();
    const found = await resolveCiToken(appDb(), token.hash);
    expect(found).toEqual({
      tokenId: token.id,
      orgId: orgB,
      projectId: bProjectId,
      scopes: { environments: ['staging'], actions: ['release.publish'] },
      expiresAt: expect.any(Date),
      revokedAt: null,
    });
    expect(found!.expiresAt.getTime()).toBeGreaterThan(inDays(29).getTime());
  });

  test('still returns a revoked token, with revokedAt set, so the caller can reject it', async () => {
    const revokedAt = new Date(Date.now() - 1000);
    const token = await seedCiToken(revokedAt);
    expect((await resolveCiToken(appDb(), token.hash))?.revokedAt).toEqual(revokedAt);
  });

  test('is null for an unknown hash or a part of a real one', async () => {
    const token = await seedCiToken();
    expect(await resolveCiToken(appDb(), hash())).toBeNull();
    expect(await resolveCiToken(appDb(), token.hash.slice(0, 8))).toBeNull();
    expect(await resolveCiToken(appDb(), '')).toBeNull();
  });
});

describe('createOrg', () => {
  test('creates the organization and makes the user its owner', async () => {
    const created = await createOrg(appDb(), u3, 'New Co', 'new-co');
    expect(created.publicId).toMatch(/^org_[a-z2-7]{26}$/);
    expect(await resolveMembership(appDb(), 'new-co', u3)).toEqual({
      orgId: created.orgId,
      role: 'owner',
      orgName: 'New Co',
      requireTwoFactor: false,
    });
    expect(await memberOrgs(appDb(), u3)).toEqual([
      {
        orgId: created.orgId,
        publicId: created.publicId,
        slug: 'new-co',
        name: 'New Co',
        role: 'owner',
      },
    ]);
    expect(await membersOf(created.orgId)).toEqual([{ userId: u3, role: 'owner' }]);
  });

  test('an existing slug raises a unique violation and creates nothing', async () => {
    expect(await pgCode(createOrg(appDb(), u3, 'Copy', 'org-a'))).toBe('23505');
    expect(await memberOrgs(appDb(), u3)).toEqual([]);
    expect(await membersOf(orgA)).toEqual([
      { userId: u1, role: 'owner' },
      { userId: u4, role: 'admin' },
    ]);
  });
});

describe('acceptInvitation', () => {
  test('accepts a pending invitation whose email matches, ignoring case and spaces', async () => {
    const token = await seedInvitation(orgB, ' User-3@Example.COM ', { role: 'developer' });
    expect(await acceptInvitation(appDb(), token, u3, 'user-3@example.com')).toEqual({
      outcome: 'accepted',
      orgId: orgB,
      role: 'developer',
    });
    expect(await membersOf(orgB)).toContainEqual({ userId: u3, role: 'developer' });
    expect(await invitationState(orgB, token)).toBeInstanceOf(Date);
  });

  test('is single-use: a second accept is not_found', async () => {
    const token = await seedInvitation(orgB, 'user-3@example.com');
    await acceptInvitation(appDb(), token, u3, 'user-3@example.com');
    expect(await acceptInvitation(appDb(), token, u3, 'user-3@example.com')).toEqual({
      outcome: 'not_found',
    });
  });

  test('two accepts of the same invitation at once: exactly one is accepted', async () => {
    const token = await seedInvitation(orgB, 'user-3@example.com');
    const outcomes = await Promise.all(
      [1, 2].map(() => acceptInvitation(appDb(), token, u3, 'user-3@example.com')),
    );
    expect(outcomes.map((o) => o.outcome).sort()).toEqual(['accepted', 'not_found']);
    expect(await membersOf(orgB)).toContainEqual({ userId: u3, role: 'viewer' });
  });

  test('a different verified email gives not_found and changes nothing', async () => {
    const token = await seedInvitation(orgB, 'user-3@example.com');
    expect(await acceptInvitation(appDb(), token, u1, 'user-1@example.com')).toEqual({
      outcome: 'not_found',
    });
    expect(await membersOf(orgB)).toEqual([
      { userId: u2, role: 'developer' },
      { userId: u4, role: 'viewer' },
    ]);
    expect(await invitationState(orgB, token)).toBeNull();
  });

  test('a user who is already a member gets already_member and the invitation stays pending', async () => {
    const token = await seedInvitation(orgA, 'USER-1@example.com', { role: 'viewer' });
    expect(await acceptInvitation(appDb(), token, u1, ' user-1@example.com')).toEqual({
      outcome: 'already_member',
      orgId: orgA,
      role: 'owner',
    });
    expect(await membersOf(orgA)).toEqual([
      { userId: u1, role: 'owner' },
      { userId: u4, role: 'admin' },
    ]);
    expect(await invitationState(orgA, token)).toBeNull();
  });

  test('an expired, revoked, already accepted or unknown invitation is not_found', async () => {
    const email = 'user-3@example.com';
    const expired = await seedInvitation(orgB, email, { expiresAt: new Date(Date.now() - 1000) });
    const revoked = await seedInvitation(orgB, email, { revokedAt: new Date() });
    const accepted = await seedInvitation(orgB, email, { acceptedAt: new Date() });
    for (const token of [expired, revoked, accepted, hash()]) {
      expect(await acceptInvitation(appDb(), token, u3, email), token).toEqual({
        outcome: 'not_found',
      });
    }
    expect(await memberOrgs(appDb(), u3)).toEqual([]);
  });
});

describe('auditMirrorSecurityEvent', () => {
  test('writes exactly one audit row into each organization of the user', async () => {
    const details = { ip: '203.0.113.7', userAgent: 'vitest' };
    expect(await auditMirrorSecurityEvent(appDb(), u4, 'security.sign_in', details)).toBe(2);
    const expected = (orgId: string) => ({
      orgId,
      actor: { type: 'user', userId: u4 },
      action: 'security.sign_in',
      targetType: 'user',
      targetId: u4,
      changes: details,
      ip: '203.0.113.7',
      userAgent: 'vitest',
    });
    expect(await auditRows(orgA)).toEqual([expected(orgA)]);
    expect(await auditRows(orgB)).toEqual([expected(orgB)]);
  });

  test('writes only into the user’s own organizations, and nothing for a user with none', async () => {
    expect(await auditMirrorSecurityEvent(appDb(), u1, 'security.sign_in', {})).toBe(1);
    expect(await auditRows(orgA)).toHaveLength(1);
    expect(await auditRows(orgB)).toEqual([]);
    expect(await auditMirrorSecurityEvent(appDb(), u3, 'security.sign_in', {})).toBe(0);
    expect(await auditMirrorSecurityEvent(appDb(), 'nobody', 'security.sign_in', {})).toBe(0);
  });
});

describe('tenant context', () => {
  test('each function leaves the caller’s ota.org_id as it was', async () => {
    const invitation = await seedInvitation(orgB, 'user-3@example.com');
    const setting = await withTenant(appDb(), orgA, async (tx) => {
      const after: Record<string, string> = {};
      const current = async () =>
        (await tx.execute<{ v: string }>(sql`select current_setting('ota.org_id', true) as v`))
          .rows[0]!.v;
      await resolveCiToken(tx, hash());
      after.resolveCiToken = await current();
      await memberOrgs(tx, u4);
      after.memberOrgs = await current();
      await resolveMembership(tx, 'org-b', u2);
      after.resolveMembership = await current();
      // These three switch ota.org_id inside the function to write under tenant_isolation.
      await createOrg(tx, u3, 'Third', 'third-org');
      after.createOrg = await current();
      expect((await acceptInvitation(tx, invitation, u3, 'user-3@example.com')).outcome).toBe(
        'accepted',
      );
      after.acceptInvitation = await current();
      expect(await auditMirrorSecurityEvent(tx, u4, 'security.sign_in', {})).toBe(2);
      after.auditMirrorSecurityEvent = await current();
      return after;
    });
    expect(setting).toEqual({
      resolveCiToken: orgA,
      memberOrgs: orgA,
      resolveMembership: orgA,
      createOrg: orgA,
      acceptInvitation: orgA,
      auditMirrorSecurityEvent: orgA,
    });
  });

  test('with no setting, ota_app still sees no row in any tenant table', async () => {
    await seedInvitation(orgB, 'user-3@example.com');
    await auditMirrorSecurityEvent(appDb(), u4, 'security.sign_in', {});
    const tables = (
      await ownerDb().execute<{ table: string }>(sql`
        select distinct c.relname as table
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
          join pg_attribute a on a.attrelid = c.oid
         where n.nspname = 'public' and c.relkind in ('r', 'p')
           and a.attname = 'org_id' and a.attnum > 0 and not a.attisdropped
         order by c.relname`)
    ).rows.map((r) => r.table);
    expect(tables).toEqual(
      expect.arrayContaining(['organizations', 'memberships', 'invitations', 'audit_events']),
    );
    for (const table of tables) {
      const { rows } = await appDb().execute<{ n: number }>(
        sql`select count(*)::int as n from ${sql.identifier(table)}`,
      );
      expect(rows[0]!.n, table).toBe(0);
    }
    // The rows exist: the functions above found them.
    expect(await memberOrgs(appDb(), u4)).toHaveLength(2);
  });
});

describe('envReleaseRule', () => {
  /** An app `web` in org B's project with three environments; staging is `selected`. */
  async function seedApp(): Promise<string> {
    return withTenant(ownerDb(), orgB, async (tx) => {
      const [app] = await tx
        .insert(apps)
        .values({
          publicId: newPublicId('app'),
          ingestKey: newIngestKey(),
          orgId: orgB,
          projectId: bProjectId,
          slug: 'web',
          name: 'Web',
          framework: 'react-native',
          platforms: ['android'],
        })
        .returning({ id: apps.id });
      const envs = await tx
        .insert(environments)
        .values(
          [
            { name: 'development', releaseAccess: 'developers' },
            { name: 'staging', releaseAccess: 'selected', requireApproval: true },
            { name: 'production', releaseAccess: 'admins' },
          ].map((e) => ({ publicId: newPublicId('env'), orgId: orgB, appId: app!.id, ...e })),
        )
        .returning({ id: environments.id, name: environments.name });
      const staging = envs.find((e) => e.name === 'staging')!;
      await tx
        .insert(environmentReleasers)
        .values({ orgId: orgB, environmentId: staging.id, userId: u2 });
      return app!.id;
    });
  }

  test('reads the access, approval and whether the user is picked', async () => {
    await seedApp();
    expect(await envReleaseRule(appDb(), orgB, 'org-b-shop', 'web', 'production', u2)).toEqual({
      releaseAccess: 'admins',
      requireApproval: false,
      picked: false,
    });
    expect(await envReleaseRule(appDb(), orgB, 'org-b-shop', 'web', 'staging', u2)).toEqual({
      releaseAccess: 'selected',
      requireApproval: true,
      picked: true,
    });
    expect(await envReleaseRule(appDb(), orgB, 'org-b-shop', 'web', 'staging', u4)).toMatchObject({
      picked: false,
    });
  });

  test('is undefined for an unknown app, or the same slugs in another organization', async () => {
    await seedApp();
    expect(
      await envReleaseRule(appDb(), orgB, 'org-b-shop', 'nope', 'production', u2),
    ).toBeUndefined();
    expect(
      await envReleaseRule(appDb(), orgA, 'org-b-shop', 'web', 'production', u1),
    ).toBeUndefined();
  });

  test('a picked developer who leaves the organization is no longer picked', async () => {
    await seedApp();
    await withTenant(ownerDb(), orgB, (tx) =>
      tx.delete(memberships).where(and(eq(memberships.orgId, orgB), eq(memberships.userId, u2))),
    );
    expect(await envReleaseRule(appDb(), orgB, 'org-b-shop', 'web', 'staging', u2)).toMatchObject({
      picked: false,
    });
  });
});
