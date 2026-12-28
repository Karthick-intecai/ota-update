import { describe, expect, test } from 'vitest';
import {
  decide,
  NEEDS_FRESH,
  ROLE_ALLOWS,
  SESSION_ONLY,
  type Permission,
} from '../src/authz/permissions';
import type { EnvName, Principal, Role } from '../src/authz/principal';

const MIN = 60_000;

const freshSession: Principal = {
  kind: 'session',
  userId: 'u1',
  sessionId: 's1',
  createdAt: new Date(Date.now() - MIN),
};
const staleSession: Principal = { ...freshSession, createdAt: new Date(Date.now() - 16 * MIN) };
const pat: Principal = { kind: 'pat', userId: 'u1', tokenId: 't1', prefix: 'ota_pat_' };
const ci: Principal = {
  kind: 'ci',
  tokenId: 't2',
  prefix: 'ota_ci_a',
  orgId: 'o1',
  projectId: 'p1',
  scopes: [{ env: 'staging', actions: ['read', 'publish'] }],
};

type Case = [
  name: string,
  input: { principal: Principal; role?: Role; permission: Permission; env?: EnvName },
  expected: ReturnType<typeof decide>,
];

const cases: Case[] = [
  [
    'viewer reads the org',
    { principal: freshSession, role: 'viewer', permission: 'org.read' },
    'allow',
  ],
  [
    'viewer writes a project',
    { principal: freshSession, role: 'viewer', permission: 'project.write' },
    'forbidden',
  ],
  [
    'developer acts on staging',
    { principal: freshSession, role: 'developer', permission: 'env.act', env: 'staging' },
    'allow',
  ],
  [
    'developer acts on production',
    { principal: freshSession, role: 'developer', permission: 'env.act', env: 'production' },
    'forbidden',
  ],
  [
    'developer adds a production channel',
    { principal: freshSession, role: 'developer', permission: 'channel.write', env: 'production' },
    'forbidden',
  ],
  [
    'developer adds a development channel',
    { principal: freshSession, role: 'developer', permission: 'channel.write', env: 'development' },
    'allow',
  ],
  [
    'developer acts with no environment named (fails closed)',
    { principal: freshSession, role: 'developer', permission: 'env.act' },
    'forbidden',
  ],
  [
    'developer writes a channel with no environment named (fails closed)',
    { principal: freshSession, role: 'developer', permission: 'channel.write' },
    'forbidden',
  ],
  [
    'admin acts on production',
    { principal: freshSession, role: 'admin', permission: 'env.act', env: 'production' },
    'allow',
  ],
  [
    'admin acts with no environment named',
    { principal: freshSession, role: 'admin', permission: 'env.act' },
    'allow',
  ],
  [
    'admin makes an admin',
    { principal: freshSession, role: 'admin', permission: 'member.manage_admins' },
    'forbidden',
  ],
  [
    'admin deletes a project',
    { principal: freshSession, role: 'admin', permission: 'catalog.delete' },
    'allow',
  ],
  [
    'developer deletes a project',
    { principal: freshSession, role: 'developer', permission: 'catalog.delete' },
    'forbidden',
  ],
  [
    'owner renames the org',
    { principal: freshSession, role: 'owner', permission: 'org.rename' },
    'allow',
  ],
  [
    'a member-less principal reads an org',
    { principal: freshSession, permission: 'org.read' },
    'forbidden',
  ],
  [
    'PAT manages members, even for an owner',
    { principal: pat, role: 'owner', permission: 'member.manage' },
    'forbidden',
  ],
  [
    'PAT registers a key for an admin',
    { principal: pat, role: 'admin', permission: 'key.write' },
    'allow',
  ],
  ['PAT creates an org', { principal: pat, permission: 'org.create' }, 'allow'],
  ['PAT reads its user', { principal: pat, permission: 'user.self' }, 'allow'],
  ['PAT manages sessions', { principal: pat, permission: 'session.manage' }, 'forbidden'],
  ['PAT approves a device', { principal: pat, permission: 'device.approve' }, 'forbidden'],
  [
    'stale session manages CI tokens',
    { principal: staleSession, role: 'owner', permission: 'ci_token.manage' },
    'reauth_required',
  ],
  [
    'stale session registers a key',
    { principal: staleSession, role: 'admin', permission: 'key.write' },
    'reauth_required',
  ],
  [
    'stale session manages its account',
    { principal: staleSession, permission: 'account.manage' },
    'reauth_required',
  ],
  [
    'stale session approves a device',
    { principal: staleSession, permission: 'device.approve' },
    'allow',
  ],
  [
    'stale session lists sessions',
    { principal: staleSession, permission: 'session.manage' },
    'allow',
  ],
  [
    'stale developer is forbidden, not asked to sign in again',
    { principal: staleSession, role: 'developer', permission: 'ci_token.manage' },
    'forbidden',
  ],
  [
    'fresh session manages CI tokens',
    { principal: freshSession, role: 'admin', permission: 'ci_token.manage' },
    'allow',
  ],
  [
    'CI token publishes to staging',
    { principal: ci, permission: 'env.act', env: 'staging' },
    'allow',
  ],
  [
    'CI token publishes to production',
    { principal: ci, permission: 'env.act', env: 'production' },
    'forbidden',
  ],
  ['CI token acts with no environment', { principal: ci, permission: 'env.act' }, 'forbidden'],
  ['CI token reads its project', { principal: ci, permission: 'org.read' }, 'allow'],
  [
    'CI token reads production',
    { principal: ci, permission: 'org.read', env: 'production' },
    'forbidden',
  ],
  ['CI token lists members', { principal: ci, permission: 'member.read' }, 'forbidden'],
  [
    'viewer lists members',
    { principal: freshSession, role: 'viewer', permission: 'member.read' },
    'allow',
  ],
  [
    'viewer reads the audit log',
    { principal: freshSession, role: 'viewer', permission: 'audit.read' },
    'allow',
  ],
  [
    'PAT reads the audit log',
    { principal: pat, role: 'viewer', permission: 'audit.read' },
    'allow',
  ],
  ['CI token reads the audit log', { principal: ci, permission: 'audit.read' }, 'forbidden'],
  [
    'stale viewer session leaves the org',
    { principal: staleSession, role: 'viewer', permission: 'member.leave' },
    'allow',
  ],
  [
    'PAT leaves the org, even for an owner',
    { principal: pat, role: 'owner', permission: 'member.leave' },
    'forbidden',
  ],
  ['CI token leaves the org', { principal: ci, permission: 'member.leave' }, 'forbidden'],
  [
    'stale session accepts an invitation',
    { principal: staleSession, permission: 'invitation.accept' },
    'allow',
  ],
  ['PAT accepts an invitation', { principal: pat, permission: 'invitation.accept' }, 'forbidden'],
  [
    'CI token accepts an invitation',
    { principal: ci, permission: 'invitation.accept' },
    'forbidden',
  ],
  ['CI token writes a project', { principal: ci, permission: 'project.write' }, 'forbidden'],
  ['CI token reads its user', { principal: ci, permission: 'user.self' }, 'forbidden'],
  ['CI token creates an org', { principal: ci, permission: 'org.create' }, 'forbidden'],
];

describe('decide', () => {
  test.each(cases)('%s', (_name, input, expected) => {
    expect(decide(input)).toBe(expected);
  });

  test('a CI token with read only cannot publish', () => {
    const readOnly: Principal = { ...ci, scopes: [{ env: 'staging', actions: ['read'] }] };
    expect(decide({ principal: readOnly, permission: 'env.act', env: 'staging' })).toBe(
      'forbidden',
    );
  });
});

describe('release.create', () => {
  test('developer may release.create, viewer may not', () => {
    expect(
      decide({ principal: freshSession, role: 'developer', permission: 'release.create' }),
    ).toBe('allow');
    expect(decide({ principal: freshSession, role: 'viewer', permission: 'release.create' })).toBe(
      'forbidden',
    );
  });

  test('a CI token with publish on staging only may release.create', () => {
    expect(decide({ principal: ci, permission: 'release.create' })).toBe('allow');
  });

  test('a CI token with publish on production only may release.create', () => {
    const prod: Principal = { ...ci, scopes: [{ env: 'production', actions: ['publish'] }] };
    expect(decide({ principal: prod, permission: 'release.create' })).toBe('allow');
  });

  test('a CI token with read only may not release.create', () => {
    const readOnly: Principal = { ...ci, scopes: [{ env: 'staging', actions: ['read'] }] };
    expect(decide({ principal: readOnly, permission: 'release.create' })).toBe('forbidden');
  });

  test('a PAT may release.create for a developer, and a stale session needs no re-auth', () => {
    expect(decide({ principal: pat, role: 'developer', permission: 'release.create' })).toBe(
      'allow',
    );
    expect(
      decide({ principal: staleSession, role: 'developer', permission: 'release.create' }),
    ).toBe('allow');
  });
});

describe('the permission table', () => {
  test('is spec 5.3: each role has what the role below has, plus its own', () => {
    expect(ROLE_ALLOWS.viewer).toEqual(['org.read', 'member.read', 'audit.read', 'member.leave']);
    expect(new Set(ROLE_ALLOWS.developer)).toEqual(
      new Set([
        'org.read',
        'member.read',
        'audit.read',
        'member.leave',
        'project.write',
        'app.write',
        'channel.write',
        'env.act',
        'release.create',
      ]),
    );
    expect(new Set(ROLE_ALLOWS.admin)).toEqual(
      new Set([
        ...ROLE_ALLOWS.developer,
        'key.write',
        'ci_token.manage',
        'invitation.manage',
        'member.manage',
        'catalog.delete',
        'release_rules.manage',
        'deployment.approve',
        'recovery.use',
      ]),
    );
    expect(new Set(ROLE_ALLOWS.owner)).toEqual(
      new Set([
        ...ROLE_ALLOWS.admin,
        'member.manage_admins',
        'org.rename',
        'org.transfer',
        'org.security',
        'recovery.admin',
      ]),
    );
  });

  test('session-only and fresh lists are exactly the brief’s', () => {
    expect(SESSION_ONLY).toEqual([
      'member.leave',
      'invitation.accept',
      'invitation.manage',
      'member.manage',
      'member.manage_admins',
      'org.rename',
      'org.transfer',
      'org.security',
      'ci_token.manage',
      'session.manage',
      'device.approve',
      'account.manage',
      'release_rules.manage',
      'deployment.approve',
    ]);
    expect(NEEDS_FRESH).toEqual([
      'member.manage',
      'member.manage_admins',
      'org.transfer',
      'org.security',
      'ci_token.manage',
      'key.write',
      'account.manage',
      'release_rules.manage',
      'recovery.admin',
      'recovery.use',
    ]);
  });
});

describe("env.act decided by the environment's release rule", () => {
  const rule = (releaseAccess: 'admins' | 'selected' | 'developers', picked = false) => ({
    releaseAccess,
    picked,
  });
  const act = (role: Role, releaseRule?: ReturnType<typeof rule>, env: EnvName = 'production') =>
    decide({ principal: freshSession, role, permission: 'env.act', env, releaseRule });

  test.each([
    [
      'admins',
      false,
      { owner: 'allow', admin: 'allow', developer: 'forbidden', viewer: 'forbidden' },
    ],
    [
      'selected',
      false,
      { owner: 'allow', admin: 'allow', developer: 'forbidden', viewer: 'forbidden' },
    ],
    ['selected', true, { owner: 'allow', admin: 'allow', developer: 'allow', viewer: 'forbidden' }],
    [
      'developers',
      false,
      { owner: 'allow', admin: 'allow', developer: 'allow', viewer: 'forbidden' },
    ],
  ] as const)('%s (picked: %s)', (access, picked, expected) => {
    for (const role of ['owner', 'admin', 'developer', 'viewer'] as const) {
      expect([role, act(role, rule(access, picked))]).toEqual([role, expected[role]]);
    }
  });

  test('applies on any environment: a developer is refused on staging set to admins', () => {
    expect(act('developer', rule('admins'), 'staging')).toBe('forbidden');
  });

  test('without a rule the old rule stays (fails closed on production)', () => {
    expect(act('developer', undefined, 'production')).toBe('forbidden');
    expect(act('developer', undefined, 'staging')).toBe('allow');
    expect(decide({ principal: freshSession, role: 'developer', permission: 'env.act' })).toBe(
      'forbidden',
    );
  });

  test('channel.write keeps the production rule whatever the release rule', () => {
    expect(
      decide({
        principal: freshSession,
        role: 'developer',
        permission: 'channel.write',
        env: 'production',
        releaseRule: rule('developers'),
      }),
    ).toBe('forbidden');
  });

  test('a CI token is decided by its scopes only', () => {
    expect(
      decide({ principal: ci, permission: 'env.act', env: 'staging', releaseRule: rule('admins') }),
    ).toBe(decide({ principal: ci, permission: 'env.act', env: 'staging' }));
  });
});

describe('release rules and approval permissions', () => {
  test('admins and owner only, from a browser session; rules need a fresh sign-in, approval not', () => {
    for (const permission of ['release_rules.manage', 'deployment.approve'] as const) {
      expect(decide({ principal: freshSession, role: 'developer', permission })).toBe('forbidden');
      expect(decide({ principal: freshSession, role: 'admin', permission })).toBe('allow');
      expect(decide({ principal: pat, role: 'owner', permission })).toBe('forbidden');
    }
    expect(
      decide({ principal: staleSession, role: 'owner', permission: 'release_rules.manage' }),
    ).toBe('reauth_required');
    expect(
      decide({ principal: staleSession, role: 'owner', permission: 'deployment.approve' }),
    ).toBe('allow');
  });
});
