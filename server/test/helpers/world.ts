import { createHash, randomBytes, sign } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Permission } from '../../src/authz/permissions';
import type { CiScope, EnvName, Role } from '../../src/authz/principal';
import { withTenant } from '../../src/db/client';
import {
  appKeys,
  appSequences,
  apps,
  blobs,
  channels,
  deploymentRequests,
  deployments,
  environmentReleasers,
  environments,
  invitations,
  memberships,
  patchJobs,
  patches,
  personalTokens,
  projects,
  releaseFiles,
  releaseDevices,
  releaseDownloads,
  recoveryKeys,
  releases,
  session,
} from '../../src/db/schema';
import { newPublicId } from '../../src/ids';
import { DeviceService } from '../../src/tokens/device.service';
import { ed25519, rsa2048 } from '../fixtures/keys';
import { checkMessage, edSign, expoChain, makeRecoverySet, type TestRecoverySet } from './recovery';
import { expoDescription, expoRollback } from './signing';
import type { TestApp } from './app';
import { appDb, ownerDb } from './db';
import { bearer, makeOrg, makePat, makeUser } from './fixtures';
import { request, sessionCookieFor } from './users';

/**
 * Two organizations, A and B, built the same way, for the isolation suite and the permissions
 * matrix. Each has one user of every role (each with a fresh session, a stale one and a personal
 * token), a project with an app (its environments and default channels) and a key, a second
 * project shaped the same (for CI tokens used outside their project), a pending invitation and
 * two CI tokens on the first project. `ROUTES` lists every credentialed `/v1` route with how to
 * call it on either org.
 */

export type OrgKey = 'A' | 'B';

export const ROLES: readonly Role[] = ['owner', 'admin', 'developer', 'viewer'];

/** The CI tokens of each organization, both on its first project. */
export const CI_SCOPES = {
  staging: [{ env: 'staging', actions: ['read', 'publish'] }],
  production: [{ env: 'production', actions: ['read'] }],
} satisfies Record<string, CiScope[]>;

export type CiKind = keyof typeof CI_SCOPES;

export interface WorldUser {
  userId: string;
  email: string;
  /** A session signed in just now. */
  cookie: string;
  /** A session signed in 16 minutes ago: past the 15-minute fresh window. */
  staleCookie: string;
  pat: string;
  /** The personal token's public ID (`pat_…`). */
  patId: string;
}

/** A project with an app, slugs as URLs use them, and the app's key (`key_…`). */
export interface Catalog {
  project: string;
  app: string;
  keyId: string;
}

export interface WorldOrg {
  id: string;
  slug: string;
  users: Record<Role, WorldUser>;
  /** A second owner, so the owner under test can leave without leaving the org ownerless. */
  spareOwner: WorldUser;
  /** A viewer whose role the member routes change (and that `restore` puts back). */
  target: WorldUser;
  catalog: Catalog;
  /** Another project with an app and key of the same slugs; the CI tokens are not on it. */
  other: Catalog;
  invitationId: string;
  ci: Record<CiKind, string>;
}

export interface World {
  t: TestApp;
  A: WorldOrg;
  B: WorldOrg;
  /** A third organization that invites the user under test, for accepting invitations. */
  lobby: { id: string; ownerId: string };
  /** What a route's `prepare` made for the next request (a project to delete, …). */
  scratch: Record<string, string>;
}

export type CallerSpec =
  { kind: 'session' | 'stale' | 'pat'; role: Role } | { kind: 'ci'; ci: CiKind };

/** Every credential kind: each role's fresh session, stale session and personal token; CI tokens. */
export const CALLERS: CallerSpec[] = [
  ...ROLES.flatMap((role) =>
    (['session', 'stale', 'pat'] as const).map((kind) => ({ kind, role })),
  ),
  { kind: 'ci', ci: 'staging' },
  { kind: 'ci', ci: 'production' },
];

export function callerLabel(spec: CallerSpec): string {
  if (spec.kind === 'ci') return `CI token (${spec.ci})`;
  const kind = { session: 'fresh session', stale: 'stale session', pat: 'personal token' };
  return `${spec.role} ${kind[spec.kind]}`;
}

/** A credential of one organization, ready to send. `user` is absent for CI tokens. */
export interface Caller {
  spec: CallerSpec;
  org: OrgKey;
  user?: WorldUser;
  cookie?: string;
  headers?: Record<string, string>;
}

export function callerIn(w: World, org: OrgKey, spec: CallerSpec): Caller {
  if (spec.kind === 'ci') return { spec, org, headers: bearer(w[org].ci[spec.ci]) };
  const user = w[org].users[spec.role];
  if (spec.kind === 'pat') return { spec, org, user, headers: bearer(user.pat) };
  return { spec, org, user, cookie: spec.kind === 'session' ? user.cookie : user.staleCookie };
}

export interface RouteCase {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** The route as Nest registers it, e.g. `/v1/orgs/:org/projects/:project`. */
  pattern: string;
  path(w: World, org: OrgKey, as: Caller): string;
  body?(w: World, org: OrgKey, as: Caller): object;
  permission: Permission;
  /** The environment the URL names, for routes with an environment parameter. */
  env?: EnvName;
  /** Makes what the request uses up, before each request (for example a project to delete). */
  prepare?(w: World, org: OrgKey, as: Caller): Promise<void>;
  /** Puts back what an allowed request changed, so the next case finds the same world. */
  restore?(w: World, org: OrgKey, as: Caller): Promise<void>;
}

let counter = 0;
/** A name no earlier request used: `${prefix}-<n>`. */
const unique = (prefix: string) => `${prefix}-${++counter}`;

const orgUrl = (w: World, org: OrgKey) => `/v1/orgs/${w[org].slug}`;
const projectUrl = (w: World, org: OrgKey) =>
  `${orgUrl(w, org)}/projects/${w[org].catalog.project}`;
const appUrl = (w: World, org: OrgKey) => `${projectUrl(w, org)}/apps/${w[org].catalog.app}`;
const envUrl = (w: World, org: OrgKey, env: EnvName) => `${appUrl(w, org)}/environments/${env}`;

/** Calls the API as the organization's owner (fresh session) and returns the body; throws unless 2xx. */
async function asOwner<T>(w: World, org: OrgKey, path: string, body?: object): Promise<T> {
  const res = await request(w.t, path, { body, cookie: w[org].users.owner.cookie });
  if (res.status >= 300) throw new Error(`setup ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

let sharedRecoverySet: TestRecoverySet | undefined;
/** One recovery set for every matrix case (RSA key generation is slow). */
const recoverySet = (): TestRecoverySet => (sharedRecoverySet ??= makeRecoverySet());

/** Registers the shared recovery set for the organization, replacing whatever it has. */
async function ensureRecoverySet(w: World, org: OrgKey): Promise<void> {
  await asOwner(w, org, `${orgUrl(w, org)}/recovery`, { ...recoverySet().body, replace: true });
}

/** A managed key `matrix` on the org's `shop/customer` app at serial 1 (rows written directly). */
async function ensureManagedKey(w: World, org: OrgKey): Promise<string> {
  return withTenant(ownerDb(), w[org].id, async (tx) => {
    const [app] = await tx
      .select({ id: apps.id })
      .from(apps)
      .innerJoin(projects, eq(projects.id, apps.projectId))
      .where(and(eq(projects.slug, w[org].catalog.project), eq(apps.slug, 'customer')));
    const [found] = await tx
      .select({ publicId: appKeys.publicId })
      .from(appKeys)
      .where(and(eq(appKeys.appId, app!.id), eq(appKeys.keyId, 'matrix')));
    if (found) return found.publicId;
    const publicId = newPublicId('key');
    await tx.insert(appKeys).values({
      publicId,
      orgId: w[org].id,
      appId: app!.id,
      algorithm: 'rsa-v1_5-sha256',
      keyId: 'matrix',
      publicKeyPem: rsa2048().publicPem,
      custody: 'managed',
      serial: 1,
      createdBy: w[org].users.owner.userId,
    });
    return publicId;
  });
}

/** A one-file draft of the org's `shop/customer` app (expo), opened and uploaded as the owner. */
async function openUploadedDraft(w: World, org: OrgKey): Promise<{ id: string; commit: object }> {
  const body = randomBytes(32);
  const sha256 = createHash('sha256').update(body).digest('hex');
  const file = {
    path: 'index.bundle',
    role: 'launch',
    sha256,
    size: body.length,
    contentType: 'application/javascript',
  };
  const d = await asOwner<{
    id: string;
    sequence: number;
    createdAt: string;
    assetBaseUrl: string;
    uploads: { url: string; headers: Record<string, string> }[];
  }>(w, org, `${appUrl(w, org)}/releases`, {
    platform: 'android',
    runtimeVersion: '1',
    files: [file],
  });
  for (const u of d.uploads) {
    const res = await fetch(u.url, {
      method: 'PUT',
      body: new Uint8Array(body),
      headers: u.headers,
    });
    if (!res.ok) throw new Error(`upload ${res.status}`);
  }
  const facts = {
    releaseId: d.id,
    sequence: d.sequence,
    createdAt: new Date(d.createdAt),
    runtimeVersion: '1',
    platform: 'android' as const,
    assetBaseUrl: d.assetBaseUrl,
    files: [{ ord: 0, ...file, role: 'launch' as const }],
  };
  const signBytes = (b: Buffer) => sign('sha256', b, rsa2048().privateKey).toString('base64');
  const description = expoDescription(facts);
  const rollback = expoRollback(facts);
  return {
    id: d.id,
    commit: {
      keyId: 'expo',
      description: description.toString('base64'),
      descriptionSignature: signBytes(description),
      rollback: rollback.toString('base64'),
      rollbackSignature: signBytes(rollback),
    },
  };
}

/** A committed release of the org's `shop/customer` app (android, runtime 1); returns its id. */
async function committedRelease(w: World, org: OrgKey): Promise<string> {
  const d = await openUploadedDraft(w, org);
  await asOwner(w, org, `${appUrl(w, org)}/releases/${d.id}/commit`, d.commit);
  return d.id;
}

const deploymentUrl = (w: World, org: OrgKey, env: EnvName) =>
  `${envUrl(w, org, env)}/channels/default/deployments/android/1`;

/** Points the env's default channel at a fresh committed release, as the owner. */
async function deployFresh(w: World, org: OrgKey, env: EnvName): Promise<void> {
  const releaseId = await committedRelease(w, org);
  const res = await request(w.t, deploymentUrl(w, org, env), {
    method: 'PUT',
    body: { releaseId },
    cookie: w[org].users.owner.cookie,
  });
  if (res.status !== 200) throw new Error(`setup deploy: ${res.status} ${await res.text()}`);
}

async function setRole(orgId: string, userId: string, role: Role): Promise<void> {
  await withTenant(appDb(), orgId, (tx) =>
    tx.update(memberships).set({ role }).where(eq(memberships.userId, userId)),
  );
}

async function ensureMember(orgId: string, userId: string, role: Role): Promise<void> {
  await withTenant(appDb(), orgId, (tx) =>
    tx.insert(memberships).values({ orgId, userId, role }).onConflictDoNothing(),
  );
}

const newKeyBody = (keyId: string) => ({
  algorithm: 'ed25519',
  keyId,
  publicKey: ed25519().publicPem,
});

/** The channel routes of one environment (ROUTES lists them once per environment). */
const channelRoutes = (env: EnvName): RouteCase[] => [
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/environments/:env/channels',
    path: (w, org) => `${envUrl(w, org, env)}/channels`,
    body: () => ({ name: unique('beta') }),
    permission: 'channel.write',
    env,
  },
  {
    method: 'DELETE',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/environments/:env/channels/:channel',
    path: (w, org) => `${envUrl(w, org, env)}/channels/${w.scratch.channel}`,
    permission: 'channel.write',
    env,
    prepare: async (w, org) => {
      w.scratch.channel = unique('gone');
      await asOwner(w, org, `${envUrl(w, org, env)}/channels`, { name: w.scratch.channel });
    },
  },
];

/**
 * A pending request on A's or B's production `world` deployment, asked by `userId` (any pending one
 * there is superseded first, so each case starts from exactly one).
 */
async function pendingRequest(w: World, org: OrgKey, userId: string): Promise<void> {
  const orgId = w[org].id;
  w.scratch.request = await withTenant(ownerDb(), orgId, async (tx) => {
    const [target] = await tx
      .select({ channelId: channels.id, releaseId: releases.id })
      .from(channels)
      .innerJoin(environments, eq(environments.id, channels.environmentId))
      .innerJoin(apps, eq(apps.id, environments.appId))
      .innerJoin(projects, eq(projects.id, apps.projectId))
      .innerJoin(releases, and(eq(releases.appId, apps.id), eq(releases.runtimeVersion, 'world')))
      .where(
        and(
          eq(projects.slug, 'shop'),
          eq(apps.slug, 'customer'),
          eq(environments.name, 'production'),
          eq(channels.name, 'default'),
        ),
      );
    await tx
      .update(deploymentRequests)
      .set({ status: 'superseded' })
      .where(
        and(
          eq(deploymentRequests.channelId, target!.channelId),
          eq(deploymentRequests.status, 'pending'),
        ),
      );
    const [row] = await tx
      .insert(deploymentRequests)
      .values({
        orgId,
        channelId: target!.channelId,
        platform: 'android',
        runtimeVersion: 'world',
        releaseId: target!.releaseId,
        rolloutPercent: 100,
        requestedByUserId: userId,
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning({ id: deploymentRequests.id });
    return row!.id;
  });
}

/** The deployment request routes (not per environment). */
const requestRoutes: RouteCase[] = [
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/deployment-requests',
    path: (w, org) => `${appUrl(w, org)}/deployment-requests`,
    permission: 'org.read',
  },
  ...(['approve', 'reject'] as const).map((verb): RouteCase => ({
    method: 'POST',
    pattern: `/v1/orgs/:org/projects/:project/apps/:app/deployment-requests/:id/${verb}`,
    path: (w, org) => `${appUrl(w, org)}/deployment-requests/${w.scratch.request}/${verb}`,
    body: () => ({}),
    permission: 'deployment.approve',
    // Asked by the org's developer, so an admin or owner caller is never deciding their own.
    prepare: (w, org) => pendingRequest(w, org, w[org].users.developer.userId),
  })),
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/deployment-requests/:id/cancel',
    path: (w, org) => `${appUrl(w, org)}/deployment-requests/${w.scratch.request}/cancel`,
    body: () => ({}),
    permission: 'user.self',
    // Asked by the caller, who may always withdraw their own request.
    prepare: (w, org, as) =>
      pendingRequest(w, org, as.user?.userId ?? w[org].users.developer.userId),
  },
];

/**
 * The release rules routes of one environment. The PUT writes the environment's default rule, so
 * the world is unchanged whoever succeeds.
 */
const releaseRuleRoutes = (env: EnvName): RouteCase[] => [
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/environments/:env/rules',
    path: (w, org) => `${envUrl(w, org, env)}/rules`,
    permission: 'org.read',
    env,
  },
  {
    method: 'PUT',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/environments/:env/rules',
    path: (w, org) => `${envUrl(w, org, env)}/rules`,
    body: () => ({
      releaseAccess: env === 'production' ? 'admins' : 'developers',
      requireApproval: false,
    }),
    permission: 'release_rules.manage',
    env,
  },
];

/** The deployment routes of one environment (ROUTES lists them once per environment). */
const deploymentRoutes = (env: EnvName): RouteCase[] => [
  {
    method: 'GET',
    pattern:
      '/v1/orgs/:org/projects/:project/apps/:app/environments/:env/channels/:channel/deployments',
    path: (w, org) => `${envUrl(w, org, env)}/channels/default/deployments`,
    permission: 'org.read',
    env,
  },
  {
    method: 'PUT',
    pattern:
      '/v1/orgs/:org/projects/:project/apps/:app/environments/:env/channels/:channel/deployments/:platform/:runtime',
    path: (w, org) => deploymentUrl(w, org, env),
    body: (w) => ({ releaseId: w.scratch.release }),
    permission: 'env.act',
    env,
    prepare: async (w, org) => {
      w.scratch.release = await committedRelease(w, org);
    },
  },
  {
    method: 'PATCH',
    pattern:
      '/v1/orgs/:org/projects/:project/apps/:app/environments/:env/channels/:channel/deployments/:platform/:runtime',
    path: (w, org) => deploymentUrl(w, org, env),
    body: () => ({ rolloutPercent: 50 }),
    permission: 'env.act',
    env,
    prepare: (w, org) => deployFresh(w, org, env),
  },
  {
    method: 'POST',
    pattern:
      '/v1/orgs/:org/projects/:project/apps/:app/environments/:env/channels/:channel/deployments/:platform/:runtime/rollback',
    path: (w, org) => `${deploymentUrl(w, org, env)}/rollback`,
    permission: 'env.act',
    env,
    prepare: (w, org) => deployFresh(w, org, env),
  },
];

/** Every `/v1` route that needs a credential (public ones are in `PUBLIC_ROUTES`). */
export const ROUTES: RouteCase[] = [
  { method: 'GET', pattern: '/v1/me', path: () => '/v1/me', permission: 'user.self' },
  {
    method: 'GET',
    pattern: '/v1/me/sessions',
    path: () => '/v1/me/sessions',
    permission: 'session.manage',
  },
  {
    method: 'DELETE',
    pattern: '/v1/me/sessions/:id',
    path: (w) => `/v1/me/sessions/${w.scratch.session}`,
    permission: 'session.manage',
    // Another session of the caller's, so the caller's own stays.
    prepare: async (w, _org, as) => {
      w.scratch.session = 'none';
      if (!as.user) return;
      const cookie = await sessionCookieFor(w.t, as.user.userId);
      w.scratch.session = await sessionIdOf(cookie);
    },
  },
  {
    method: 'GET',
    pattern: '/v1/me/security-events',
    path: () => '/v1/me/security-events',
    permission: 'session.manage',
  },
  {
    method: 'POST',
    pattern: '/v1/me/trusted-devices/forget',
    path: () => '/v1/me/trusted-devices/forget',
    permission: 'session.manage',
  },
  {
    method: 'POST',
    pattern: '/v1/me/two-factor-prompt',
    path: () => '/v1/me/two-factor-prompt',
    permission: 'user.self',
  },
  { method: 'GET', pattern: '/v1/me/tokens', path: () => '/v1/me/tokens', permission: 'user.self' },
  {
    // The caller's own personal token: the one a personal token may revoke (`ota logout`).
    method: 'DELETE',
    pattern: '/v1/me/tokens/:id',
    path: (_w, _org, as) => `/v1/me/tokens/${as.user?.patId ?? 'pat_none'}`,
    permission: 'user.self',
    restore: async (_w, _org, as) => {
      if (!as.user) return;
      await appDb()
        .update(personalTokens)
        .set({ revokedAt: null })
        .where(eq(personalTokens.userId, as.user.userId));
    },
  },
  {
    method: 'POST',
    pattern: '/v1/device/approve',
    path: () => '/v1/device/approve',
    body: (w) => ({ user_code: w.scratch.userCode, decision: 'deny' }),
    permission: 'device.approve',
    prepare: async (w) => {
      w.scratch.userCode = (await w.t.app.get(DeviceService).create('matrix')).user_code;
    },
  },
  {
    method: 'POST',
    pattern: '/v1/invitations/:token/accept',
    path: (w) => `/v1/invitations/${w.scratch.invitationToken}/accept`,
    permission: 'invitation.accept',
    prepare: async (w, _org, as) => {
      w.scratch.invitationToken = randomBytes(32).toString('base64url');
      if (!as.user) return;
      await inviteToLobby(w, as.user, w.scratch.invitationToken);
    },
    restore: async (w, _org, as) => {
      if (!as.user) return;
      const userId = as.user.userId;
      await withTenant(appDb(), w.lobby.id, (tx) =>
        tx.delete(memberships).where(eq(memberships.userId, userId)),
      );
    },
  },
  {
    method: 'POST',
    pattern: '/v1/orgs',
    path: () => '/v1/orgs',
    body: () => {
      const slug = unique('neworg');
      return { name: slug, slug };
    },
    permission: 'org.create',
  },
  { method: 'GET', pattern: '/v1/orgs', path: () => '/v1/orgs', permission: 'user.self' },
  { method: 'GET', pattern: '/v1/orgs/:org', path: orgUrl, permission: 'org.read' },
  {
    method: 'PATCH',
    pattern: '/v1/orgs/:org',
    path: orgUrl,
    body: () => ({ name: 'Renamed' }),
    permission: 'org.rename',
  },
  {
    // Turning it off: allowed callers get 200 without changing who can reach the org.
    method: 'PATCH',
    pattern: '/v1/orgs/:org/security',
    path: (w, org) => `${orgUrl(w, org)}/security`,
    body: () => ({ requireTwoFactor: false }),
    permission: 'org.security',
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/recovery',
    path: (w, org) => `${orgUrl(w, org)}/recovery`,
    permission: 'org.read',
    prepare: (w, org) => ensureRecoverySet(w, org),
  },
  {
    // replace: true, so every allowed caller gets 201 whether or not a set exists.
    method: 'POST',
    pattern: '/v1/orgs/:org/recovery',
    path: (w, org) => `${orgUrl(w, org)}/recovery`,
    body: () => ({ ...recoverySet().body, replace: true }),
    permission: 'recovery.admin',
  },
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/recovery/challenge',
    path: (w, org) => `${orgUrl(w, org)}/recovery/challenge`,
    body: () => ({ holder: 1 }),
    permission: 'recovery.use',
    prepare: (w, org) => ensureRecoverySet(w, org),
  },
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/recovery/check',
    path: (w, org) => `${orgUrl(w, org)}/recovery/check`,
    body: (w) => ({ holder: 1, nonce: w.scratch.nonce, signature: w.scratch.signature }),
    permission: 'recovery.use',
    // A fresh challenge, signed by holder 1, before each request.
    prepare: async (w, org) => {
      await ensureRecoverySet(w, org);
      const { nonce } = await asOwner<{ nonce: string }>(
        w,
        org,
        `${orgUrl(w, org)}/recovery/challenge`,
        { holder: 1 },
      );
      w.scratch.nonce = nonce;
      w.scratch.signature = edSign(
        recoverySet().holders[0].edPrivate,
        checkMessage(w[org].slug, 1, nonce),
      );
    },
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/members',
    path: (w, org) => `${orgUrl(w, org)}/members`,
    permission: 'member.read',
  },
  {
    method: 'PATCH',
    pattern: '/v1/orgs/:org/members/:userId',
    path: (w, org) => `${orgUrl(w, org)}/members/${w[org].target.userId}`,
    body: () => ({ role: 'developer' }),
    permission: 'member.manage',
    restore: (w, org) => setRole(w[org].id, w[org].target.userId, 'viewer'),
  },
  {
    // The caller leaves: what any member may do. Removing someone else is checked in the service.
    method: 'DELETE',
    pattern: '/v1/orgs/:org/members/:userId',
    path: (w, org, as) => `${orgUrl(w, org)}/members/${as.user?.userId ?? w[org].target.userId}`,
    permission: 'member.leave',
    restore: async (w, org, as) => {
      if (as.user && as.spec.kind !== 'ci') {
        await ensureMember(w[org].id, as.user.userId, as.spec.role);
      }
    },
  },
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/transfer-ownership',
    path: (w, org) => `${orgUrl(w, org)}/transfer-ownership`,
    body: (w, org) => ({ userId: w[org].target.userId }),
    permission: 'org.transfer',
    restore: (w, org) => setRole(w[org].id, w[org].target.userId, 'viewer'),
  },
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/invitations',
    path: (w, org) => `${orgUrl(w, org)}/invitations`,
    body: () => ({ email: `${unique('invitee')}@example.com`, role: 'developer' }),
    permission: 'invitation.manage',
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/invitations',
    path: (w, org) => `${orgUrl(w, org)}/invitations`,
    permission: 'invitation.manage',
  },
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/invitations/:id/resend',
    path: (w, org) => `${orgUrl(w, org)}/invitations/${w[org].invitationId}/resend`,
    permission: 'invitation.manage',
  },
  {
    method: 'DELETE',
    pattern: '/v1/orgs/:org/invitations/:id',
    path: (w, org) => `${orgUrl(w, org)}/invitations/${w.scratch.invitation}`,
    permission: 'invitation.manage',
    prepare: async (w, org) => {
      const body = { email: `${unique('revoked')}@example.com`, role: 'viewer' };
      w.scratch.invitation = (
        await asOwner<{ id: string }>(w, org, `${orgUrl(w, org)}/invitations`, body)
      ).id;
    },
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/audit-events',
    path: (w, org) => `${orgUrl(w, org)}/audit-events`,
    permission: 'audit.read',
  },
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/projects',
    path: (w, org) => `${orgUrl(w, org)}/projects`,
    body: () => {
      const slug = unique('proj');
      return { name: slug, slug };
    },
    permission: 'project.write',
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects',
    path: (w, org) => `${orgUrl(w, org)}/projects`,
    permission: 'org.read',
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects/:project',
    path: projectUrl,
    permission: 'org.read',
  },
  {
    method: 'PATCH',
    pattern: '/v1/orgs/:org/projects/:project',
    path: projectUrl,
    body: () => ({ name: 'Renamed' }),
    permission: 'project.write',
  },
  {
    method: 'DELETE',
    pattern: '/v1/orgs/:org/projects/:project',
    path: (w, org) => `${orgUrl(w, org)}/projects/${w.scratch.project}`,
    permission: 'catalog.delete',
    prepare: async (w, org) => {
      w.scratch.project = unique('gone');
      const body = { name: 'Gone', slug: w.scratch.project };
      await asOwner(w, org, `${orgUrl(w, org)}/projects`, body);
    },
  },
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/projects/:project/apps',
    path: (w, org) => `${projectUrl(w, org)}/apps`,
    body: () => newAppBody(unique('app')),
    permission: 'app.write',
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects/:project/apps',
    path: (w, org) => `${projectUrl(w, org)}/apps`,
    permission: 'org.read',
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app',
    path: appUrl,
    permission: 'org.read',
  },
  {
    method: 'PATCH',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app',
    path: appUrl,
    body: () => ({ name: 'Renamed' }),
    permission: 'app.write',
  },
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/ingest-key/regenerate',
    path: (w, org) => `${appUrl(w, org)}/ingest-key/regenerate`,
    permission: 'app.write',
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/events',
    path: (w, org) => `${appUrl(w, org)}/events`,
    permission: 'org.read',
  },
  {
    method: 'DELETE',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app',
    path: (w, org) => `${projectUrl(w, org)}/apps/${w.scratch.app}`,
    permission: 'catalog.delete',
    prepare: async (w, org) => {
      w.scratch.app = unique('gone');
      await asOwner(w, org, `${projectUrl(w, org)}/apps`, newAppBody(w.scratch.app));
    },
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/environments',
    path: (w, org) => `${appUrl(w, org)}/environments`,
    permission: 'org.read',
  },
  ...channelRoutes('development'),
  ...channelRoutes('staging'),
  ...channelRoutes('production'),
  ...deploymentRoutes('development'),
  ...deploymentRoutes('staging'),
  ...deploymentRoutes('production'),
  ...releaseRuleRoutes('development'),
  ...releaseRuleRoutes('staging'),
  ...releaseRuleRoutes('production'),
  ...requestRoutes,
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/keys',
    path: (w, org) => `${appUrl(w, org)}/keys`,
    body: () => newKeyBody(unique('key')),
    permission: 'key.write',
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/keys',
    path: (w, org) => `${appUrl(w, org)}/keys`,
    permission: 'org.read',
  },
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/keys/:id/retire',
    path: (w, org) => `${appUrl(w, org)}/keys/${w.scratch.key}/retire`,
    permission: 'key.write',
    prepare: async (w, org) => {
      const body = newKeyBody(unique('retired'));
      w.scratch.key = (await asOwner<{ id: string }>(w, org, `${appUrl(w, org)}/keys`, body)).id;
    },
  },
  {
    // A renewal of a managed key already at serial 1: allowed callers get 200 every time.
    method: 'POST',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/keys/:id/certificate',
    path: (w, org) => `${appUrl(w, org)}/keys/${w.scratch.managedKey}/certificate`,
    body: () => ({
      chain: expoChain(recoverySet().holders[0], recoverySet(), rsa2048().publicPem),
      serial: 1,
    }),
    permission: 'recovery.use',
    prepare: async (w, org) => {
      await ensureRecoverySet(w, org);
      w.scratch.managedKey = await ensureManagedKey(w, org);
    },
  },
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/releases',
    path: (w, org) => `${appUrl(w, org)}/releases`,
    body: () => ({
      platform: 'android',
      runtimeVersion: '1',
      files: [
        {
          path: 'index.bundle',
          role: 'launch',
          sha256: createHash('sha256').update(unique('bundle')).digest('hex'),
          size: 10,
          contentType: 'application/javascript',
        },
      ],
    }),
    permission: 'release.create',
  },
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/releases/:id/commit',
    path: (w, org) => `${appUrl(w, org)}/releases/${w.scratch.release}/commit`,
    body: (w) => JSON.parse(w.scratch.commit!) as object,
    permission: 'release.create',
    prepare: async (w, org) => {
      const d = await openUploadedDraft(w, org);
      w.scratch.release = d.id;
      w.scratch.commit = JSON.stringify(d.commit);
    },
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/releases',
    path: (w, org) => `${appUrl(w, org)}/releases`,
    permission: 'org.read',
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/releases/:id/funnel',
    path: (w, org) => `${appUrl(w, org)}/releases/${w.scratch.release}/funnel`,
    permission: 'org.read',
    prepare: async (w, org) => {
      w.scratch.release = await committedRelease(w, org);
    },
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/deployments',
    path: (w, org) => `${appUrl(w, org)}/deployments`,
    permission: 'org.read',
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects/:project/apps/:app/releases/:id',
    path: (w, org) => `${appUrl(w, org)}/releases/${w.scratch.release}`,
    permission: 'org.read',
    prepare: async (w, org) => {
      w.scratch.release = (await openUploadedDraft(w, org)).id;
    },
  },
  {
    method: 'POST',
    pattern: '/v1/orgs/:org/projects/:project/ci-tokens',
    path: (w, org) => `${projectUrl(w, org)}/ci-tokens`,
    body: () => newCiTokenBody(),
    permission: 'ci_token.manage',
  },
  {
    method: 'GET',
    pattern: '/v1/orgs/:org/projects/:project/ci-tokens',
    path: (w, org) => `${projectUrl(w, org)}/ci-tokens`,
    permission: 'ci_token.manage',
  },
  {
    method: 'DELETE',
    pattern: '/v1/orgs/:org/projects/:project/ci-tokens/:id',
    path: (w, org) => `${projectUrl(w, org)}/ci-tokens/${w.scratch.ciToken}`,
    permission: 'ci_token.manage',
    prepare: async (w, org) => {
      const path = `${projectUrl(w, org)}/ci-tokens`;
      w.scratch.ciToken = (await asOwner<{ id: string }>(w, org, path, newCiTokenBody())).id;
    },
  },
];

/** The `/v1` routes anyone may call; no credential, so neither suite sends them. */
export const PUBLIC_ROUTES = [
  'GET /v1/assets/:appId/:sha256',
  'GET /v1/expo/:appId/manifest',
  'GET /v1/native/:appId/manifest',
  'GET /v1/auth/providers',
  'GET /v1/openapi.json',
  'GET /v1/invitations/:token',
  'POST /v1/device/code',
  'POST /v1/device/token',
];

function newAppBody(slug: string) {
  return { name: slug, slug, framework: 'expo', platforms: ['android', 'ios'] };
}

function newCiTokenBody() {
  return {
    name: unique('ci'),
    expiresInDays: 30,
    scopes: [{ env: 'development', actions: ['read'] }],
  };
}

/** Sends `route` to organization `org` with the caller's credential (no prepare, no restore). */
export function send(w: World, route: RouteCase, org: OrgKey, as: Caller): Promise<Response> {
  return request(w.t, route.path(w, org, as), {
    method: route.method,
    body: route.body?.(w, org, as) ?? (route.method === 'POST' ? {} : undefined),
    cookie: as.cookie,
    headers: as.headers,
  });
}

/** The world with `org`'s first project swapped for its other one (a CI token's wrong project). */
export function withOtherProject(w: World, org: OrgKey): World {
  return { ...w, [org]: { ...w[org], catalog: w[org].other } };
}

/** The ID of the session a `sessionCookieFor` cookie carries. */
async function sessionIdOf(cookie: string): Promise<string> {
  const token = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1)).split('.')[0]!;
  const [row] = await ownerDb()
    .select({ id: session.id })
    .from(session)
    .where(eq(session.token, token));
  return row!.id;
}

/** A pending invitation to the lobby for `user`, whose link token is `token`. */
async function inviteToLobby(w: World, user: WorldUser, token: string): Promise<void> {
  await withTenant(appDb(), w.lobby.id, (tx) =>
    tx.insert(invitations).values({
      publicId: newPublicId('inv'),
      orgId: w.lobby.id,
      email: user.email,
      role: 'viewer',
      tokenHash: createHash('sha256').update(token).digest('hex'),
      invitedBy: w.lobby.ownerId,
      expiresAt: new Date(Date.now() + 86_400_000),
    }),
  );
}

async function makeWorldUser(t: TestApp, email: string): Promise<WorldUser> {
  const { userId, cookie } = await makeUser(t, email);
  const staleCookie = await sessionCookieFor(t, userId);
  await ownerDb()
    .update(session)
    .set({ createdAt: sql`now() - interval '16 minutes'` })
    .where(and(eq(session.userId, userId), eq(session.id, await sessionIdOf(staleCookie))));
  const pat = await makePat(userId);
  const [row] = await appDb()
    .select({ publicId: personalTokens.publicId })
    .from(personalTokens)
    .where(eq(personalTokens.tokenHash, createHash('sha256').update(pat).digest('hex')));
  return { userId, email, cookie, staleCookie, pat, patId: row!.publicId };
}

async function buildOrg(w: World, key: OrgKey): Promise<WorldOrg> {
  const slug = `org-${key.toLowerCase()}`;
  const user = (name: string) => makeWorldUser(w.t, `${name}@${slug}.example.com`);
  const users = {
    owner: await user('owner'),
    admin: await user('admin'),
    developer: await user('developer'),
    viewer: await user('viewer'),
  };
  const spareOwner = await user('spare-owner');
  const target = await user('target');
  const id = await makeOrg(users.owner.userId, slug);
  for (const [role, member] of [
    ['admin', users.admin],
    ['developer', users.developer],
    ['viewer', users.viewer],
    ['owner', spareOwner],
    ['viewer', target],
  ] as const) {
    await ensureMember(id, member.userId, role);
  }
  const org = { id, slug, users, spareOwner, target } as WorldOrg;
  w[key] = org;

  const makeCatalog = async (project: string): Promise<Catalog> => {
    const base = `/v1/orgs/${slug}/projects`;
    await asOwner(w, key, base, { name: project, slug: project });
    await asOwner(w, key, `${base}/${project}/apps`, newAppBody('customer'));
    const appBase = `${base}/${project}/apps/customer`;
    const keyRow = await asOwner<{ id: string }>(w, key, `${appBase}/keys`, newKeyBody('main'));
    await asOwner(w, key, `${appBase}/keys`, {
      algorithm: 'rsa-v1_5-sha256',
      keyId: 'expo',
      publicKey: rsa2048().publicPem,
    });
    return { project, app: 'customer', keyId: keyRow.id };
  };
  org.catalog = await makeCatalog('shop');
  org.other = await makeCatalog('other');
  org.invitationId = (
    await asOwner<{ id: string }>(w, key, `/v1/orgs/${slug}/invitations`, {
      email: `invitee@${slug}.example.com`,
      role: 'developer',
    })
  ).id;
  const ciToken = async (scopes: CiScope[]) =>
    (
      await asOwner<{ token: string }>(w, key, `/v1/orgs/${slug}/projects/shop/ci-tokens`, {
        name: 'ci',
        expiresInDays: 30,
        scopes,
      })
    ).token;
  org.ci = {
    staging: await ciToken(CI_SCOPES.staging),
    production: await ciToken(CI_SCOPES.production),
  };
  await seedReleaseRows(id);
  // The org's recovery set (public halves only), so the isolation snapshot covers recovery_keys.
  await withTenant(ownerDb(), id, (tx) =>
    tx.insert(recoveryKeys).values(
      recoverySet().body.holders.map((h) => ({
        orgId: id,
        holder: h.holder,
        ed25519PublicKey: h.ed25519PublicKey,
        certificatePem: h.certificate,
        createdBy: users.owner.userId,
      })),
    ),
  );
  return org;
}

/**
 * One row in each release pipeline table for the org's `shop/customer` app (written as ota_owner),
 * so the isolation snapshot covers those tables too.
 */
async function seedReleaseRows(orgId: string): Promise<void> {
  const sha = (c: string) => c.repeat(64);
  await withTenant(ownerDb(), orgId, async (tx) => {
    const [app] = await tx
      .select({ id: apps.id })
      .from(apps)
      .innerJoin(projects, eq(projects.id, apps.projectId))
      .where(and(eq(projects.slug, 'shop'), eq(apps.slug, 'customer')));
    const [channel] = await tx
      .select({ id: channels.id })
      .from(channels)
      .innerJoin(environments, eq(environments.id, channels.environmentId))
      .where(and(eq(environments.appId, app!.id), eq(environments.name, 'production')));
    const [release] = await tx
      .insert(releases)
      .values({
        id: crypto.randomUUID(),
        orgId,
        appId: app!.id,
        platform: 'android',
        runtimeVersion: 'world',
        protocol: 'native-v1',
        status: 'committed',
        sequence: 0,
        createdAt: new Date(),
        expiresAt: new Date(),
        createdBy: 'world-seed',
      })
      .returning({ id: releases.id });
    await tx.insert(appSequences).values({ appId: app!.id, orgId, nextSequence: 2 });
    await tx.insert(releaseFiles).values({
      orgId,
      releaseId: release!.id,
      ord: 0,
      role: 'launch',
      path: 'index.android.bundle',
      sha256: sha('a'),
      size: 1,
      contentType: 'application/javascript',
    });
    await tx.insert(blobs).values({ orgId, sha256: sha('a'), size: 1 });
    await tx.insert(releaseDevices).values({
      orgId,
      releaseId: release!.id,
      deviceId: 'world-device',
      offeredAt: new Date(),
    });
    await tx.insert(releaseDownloads).values({
      orgId,
      releaseId: release!.id,
      day: new Date().toISOString().slice(0, 10),
      count: 1,
    });
    await tx.insert(deployments).values({
      orgId,
      channelId: channel!.id,
      platform: 'android',
      runtimeVersion: 'world',
      currentReleaseId: release!.id,
    });
    // A decided (not pending) request and a picked developer on staging: rows for the snapshot
    // that never change what the routes under test do.
    const [developer] = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(and(eq(memberships.orgId, orgId), eq(memberships.role, 'developer')));
    await tx.insert(deploymentRequests).values({
      orgId,
      channelId: channel!.id,
      platform: 'android',
      runtimeVersion: 'world',
      releaseId: release!.id,
      rolloutPercent: 100,
      requestedByUserId: developer!.userId,
      status: 'rejected',
      expiresAt: new Date(),
    });
    const [staging] = await tx
      .select({ id: environments.id })
      .from(environments)
      .where(and(eq(environments.appId, app!.id), eq(environments.name, 'staging')));
    await tx
      .insert(environmentReleasers)
      .values({ orgId, environmentId: staging!.id, userId: developer!.userId });
    await tx
      .insert(patchJobs)
      .values({ orgId, appId: app!.id, fromSha256: sha('a'), toSha256: sha('b'), status: 'done' });
    await tx.insert(patches).values({
      orgId,
      fromSha256: sha('a'),
      toSha256: sha('b'),
      algorithm: 'bsdiff',
      patchSha256: sha('c'),
      size: 1,
    });
  });
}

/** Builds organizations A and B (and the lobby) in an empty database. */
export async function buildWorld(t: TestApp): Promise<World> {
  const w = { t, scratch: {} } as World;
  await buildOrg(w, 'A');
  await buildOrg(w, 'B');
  const lobbyOwner = await makeUser(t, 'owner@lobby.example.com');
  w.lobby = { id: await makeOrg(lobbyOwner.userId, 'lobby'), ownerId: lobbyOwner.userId };
  return w;
}
