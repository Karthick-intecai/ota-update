import { randomBytes } from 'node:crypto';
import { expect } from 'vitest';
import type { Role } from '../../src/authz/principal';
import type { DraftFacts } from '../../src/releases/protocols';
import type { TestApp } from './app';
import { addMember, makeOrg, makeUser } from './fixtures';
import { makeEd25519, nativeDescription, nativeRollback, sha256Hex, type TestKey } from './signing';
import { request } from './users';

export interface Member {
  userId: string;
  cookie: string;
}

/** An org with project `shop` and react-native app `rn-app` (android + ios) with an Ed25519 key. */
export interface ReleaseOrg {
  id: string;
  slug: string;
  members: Record<Role, Member>;
  key: TestKey;
  appUrl: string;
}

export interface PublishOptions {
  platform?: 'android' | 'ios';
  runtimeVersion?: string;
  as?: Member;
  /** The launch file's bytes (default: a fresh random bundle). */
  bytes?: Buffer;
}

/** Test helpers that drive the release API the way the CLI will (native-v1). */
export function releaseFlow(t: TestApp) {
  async function makeReleaseOrg(slug: string): Promise<ReleaseOrg> {
    const members = {} as Record<Role, Member>;
    for (const role of ['owner', 'admin', 'developer', 'viewer'] as const) {
      members[role] = await makeUser(t, `${role}@${slug}.com`);
    }
    const id = await makeOrg(members.owner.userId, slug);
    for (const role of ['admin', 'developer', 'viewer'] as const) {
      await addMember(id, members[role].userId, role);
    }
    const owner = members.owner.cookie;
    const project = await request(t, `/v1/orgs/${slug}/projects`, {
      cookie: owner,
      body: { name: 'Shop', slug: 'shop' },
    });
    expect(project.status).toBe(201);
    const app = await request(t, `/v1/orgs/${slug}/projects/shop/apps`, {
      cookie: owner,
      body: {
        name: 'RN',
        slug: 'rn-app',
        framework: 'react-native',
        platforms: ['android', 'ios'],
      },
    });
    expect(app.status).toBe(201);
    const appUrl = `/v1/orgs/${slug}/projects/shop/apps/rn-app`;
    const key = makeEd25519();
    const registered = await request(t, `${appUrl}/keys`, {
      cookie: owner,
      body: { algorithm: 'ed25519', keyId: 'main', publicKey: key.publicKeyPem },
    });
    expect(registered.status).toBe(201);
    return { id, slug, members, key, appUrl };
  }

  /** Drafts, uploads and commits a one-file release; returns its id and sequence. */
  async function publish(
    org: ReleaseOrg,
    opts: PublishOptions = {},
  ): Promise<{ id: string; sequence: number; launchSha256: string; bytes: Buffer }> {
    const platform = opts.platform ?? 'android';
    const runtimeVersion = opts.runtimeVersion ?? '1.0.0';
    const as = opts.as ?? org.members.developer;
    const bytes = opts.bytes ?? Buffer.from(`// bundle ${randomBytes(16).toString('hex')}`);
    const file = {
      path: `index.${platform}.bundle`,
      role: 'launch' as const,
      sha256: sha256Hex(bytes),
      size: bytes.length,
      contentType: 'application/javascript',
    };
    const res = await request(t, `${org.appUrl}/releases`, {
      cookie: as.cookie,
      body: { platform, runtimeVersion, files: [file] },
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const d = (await res.json()) as {
      id: string;
      sequence: number;
      createdAt: string;
      assetBaseUrl: string;
      uploads: { url: string; headers: Record<string, string> }[];
    };
    for (const u of d.uploads) {
      const put = await fetch(u.url, {
        method: 'PUT',
        body: new Uint8Array(bytes),
        headers: u.headers,
      });
      expect(put.ok).toBe(true);
    }
    const facts: DraftFacts = {
      releaseId: d.id,
      sequence: d.sequence,
      createdAt: new Date(d.createdAt),
      runtimeVersion,
      platform,
      assetBaseUrl: d.assetBaseUrl,
      files: [{ ord: 0, ...file }],
    };
    const description = nativeDescription(facts);
    const rollback = nativeRollback(facts);
    const committed = await request(t, `${org.appUrl}/releases/${d.id}/commit`, {
      cookie: as.cookie,
      body: {
        keyId: 'main',
        description: description.toString('base64'),
        descriptionSignature: org.key.sign(description),
        rollback: rollback.toString('base64'),
        rollbackSignature: org.key.sign(rollback),
      },
    });
    expect(committed.status, await committed.clone().text()).toBe(200);
    return { id: d.id, sequence: d.sequence, launchSha256: file.sha256, bytes };
  }

  /** Opens a draft without committing it; returns its id. */
  async function openDraft(org: ReleaseOrg, opts: PublishOptions = {}): Promise<string> {
    const res = await request(t, `${org.appUrl}/releases`, {
      cookie: (opts.as ?? org.members.developer).cookie,
      body: {
        platform: opts.platform ?? 'android',
        runtimeVersion: opts.runtimeVersion ?? '1.0.0',
        files: [
          {
            path: 'index.android.bundle',
            role: 'launch',
            sha256: sha256Hex(randomBytes(8)),
            size: 8,
            contentType: 'application/javascript',
          },
        ],
      },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  return { makeReleaseOrg, publish, openDraft };
}
