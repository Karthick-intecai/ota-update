import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { CiScope, Role } from '../../src/authz/principal';
import { withTenant } from '../../src/db/client';
import { createOrg } from '../../src/db/definer';
import {
  auditEvents,
  ciTokens,
  memberships,
  organizations,
  personalTokens,
  projects,
  session,
  user,
} from '../../src/db/schema';
import { newPublicId } from '../../src/ids';
import type { TestApp } from './app';
import { appDb, ownerDb } from './db';
import { sessionCookieFor } from './users';

/**
 * Rows written straight to the database, for tests that need users, organizations and tokens
 * without sign-up round trips.
 */

/** A verified user with a fresh session cookie. */
export async function makeUser(
  t: TestApp,
  email: string,
): Promise<{ userId: string; cookie: string }> {
  const userId = randomBytes(12).toString('hex');
  await appDb().insert(user).values({ id: userId, name: 'Test', email, emailVerified: true });
  return { userId, cookie: await sessionCookieFor(t, userId) };
}

/** Makes the user's sessions look created `minutes` ago. */
export async function ageSessions(userId: string, minutes: number): Promise<void> {
  await ownerDb()
    .update(session)
    .set({ createdAt: sql`now() - make_interval(mins => ${minutes})` })
    .where(eq(session.userId, userId));
}

/** An organization owned by `ownerId`; returns its internal ID. */
export async function makeOrg(ownerId: string, slug: string): Promise<string> {
  return (await createOrg(appDb(), ownerId, slug, slug)).orgId;
}

export async function addMember(orgId: string, userId: string, role: Role): Promise<void> {
  await withTenant(appDb(), orgId, (tx) => tx.insert(memberships).values({ orgId, userId, role }));
}

/** The organization's members and roles, ordered by user ID. */
export async function membersOf(orgId: string): Promise<{ userId: string; role: string }[]> {
  return withTenant(appDb(), orgId, (tx) =>
    tx
      .select({ userId: memberships.userId, role: memberships.role })
      .from(memberships)
      .orderBy(asc(memberships.userId)),
  );
}

/** The organization's audit rows with this action. */
export async function auditRows(orgId: string, action: string) {
  return withTenant(appDb(), orgId, (tx) =>
    tx
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.orgId, orgId), eq(auditEvents.action, action))),
  );
}

/** A personal token for the user, valid for an hour. */
export async function makePat(userId: string): Promise<string> {
  const token = `ota_pat_${randomBytes(32).toString('base64url')}`;
  await appDb()
    .insert(personalTokens)
    .values({
      publicId: newPublicId('pat'),
      userId,
      name: 'laptop',
      tokenHash: createHash('sha256').update(token).digest('hex'),
      tokenPrefix: token.slice(0, 8),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
  return token;
}

/** A CI token for a new project `mobile` in the organization, valid for a day. */
export async function makeCiToken(
  orgId: string,
  createdBy: string,
  scopes: CiScope[],
): Promise<string> {
  const token = `ota_ci_${randomBytes(32).toString('base64url')}`;
  await withTenant(appDb(), orgId, async (tx) => {
    const [project] = await tx
      .insert(projects)
      .values({ publicId: newPublicId('prj'), orgId, slug: 'mobile', name: 'Mobile' })
      .returning({ id: projects.id });
    await tx.insert(ciTokens).values({
      publicId: newPublicId('cit'),
      orgId,
      projectId: project!.id,
      name: 'ci',
      tokenHash: createHash('sha256').update(token).digest('hex'),
      tokenPrefix: token.slice(0, 8),
      scopes,
      createdBy,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
  });
  return token;
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** The internal ID of the organization with this slug (read as ota_owner, through its policy). */
export async function orgIdBySlug(slug: string): Promise<string> {
  const [row] = await ownerDb()
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.slug, slug));
  if (!row) throw new Error(`No organization ${slug}`);
  return row.id;
}
