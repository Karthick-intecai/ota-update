import { randomBytes } from 'node:crypto';
import { expect } from 'vitest';
import type { Role } from '../../src/authz/principal';
import type { DraftFacts } from '../../src/releases/protocols';
import type { TestApp } from './app';
import { addMember, makeOrg, makeUser } from './fixtures';
import {
  expoDescription,
  expoRollback,
  makeEd25519,
  makeRsa,
  nativeDescription,
  nativeRollback,
  sha256Hex,
  type TestKey,
} from './signing';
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
  /** How releases are described: `native` (react-native app) or `expo` (expo app, RSA key). */
  protocol?: 'native' | 'expo';
}

export interface DeployOptions {
  env?: 'development' | 'staging' | 'production';
  channel?: string;
  platform?: 'android' | 'ios';
  runtimeVersion?: string;
  rolloutPercent?: number;
}

export interface PublishOptions {
  platform?: 'android' | 'ios';
  runtimeVersion?: string;
  as?: Member;
  /** The launch file's bytes (default: a fresh random bundle). */
  bytes?: Buffer;
  /** Extra asset files (role `asset`, `image/png`). */
  assets?: Buffer[];
  /** The key to commit with (default `main`). */
  keyId?: string;
  /** Commit without signatures (a managed key: the server signs). */
  unsigned?: boolean;
  /** Who commits (default: `as`). */
  commitAs?: Member;
  /** The commit's expected status (default 200). */
  expectCommit?: number;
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
  ): Promise<{
    commit: Response;
    id: string;
    sequence: number;
    launchSha256: string;
    bytes: Buffer;
    description: Buffer;
    rollback: Buffer;
  }> {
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
    const assetFiles = (opts.assets ?? []).map((b, i) => ({
      path: `assets/a${i}.png`,
      role: 'asset' as const,
      sha256: sha256Hex(b),
      size: b.length,
      contentType: 'image/png',
    }));
    const contents = new Map([[file.sha256, bytes]]);
    (opts.assets ?? []).forEach((b) => contents.set(sha256Hex(b), b));
    const res = await request(t, `${org.appUrl}/releases`, {
      cookie: as.cookie,
      body: { platform, runtimeVersion, files: [file, ...assetFiles] },
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const d = (await res.json()) as {
      id: string;
      sequence: number;
      createdAt: string;
      assetBaseUrl: string;
      uploads: { sha256: string; url: string; headers: Record<string, string> }[];
    };
    for (const u of d.uploads) {
      const put = await fetch(u.url, {
        method: 'PUT',
        body: new Uint8Array(contents.get(u.sha256)!),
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
      files: [file, ...assetFiles].map((f, ord) => ({ ord, ...f })),
    };
    const expo = org.protocol === 'expo';
    const description = expo ? expoDescription(facts) : nativeDescription(facts);
    const rollback = expo ? expoRollback(facts) : nativeRollback(facts);
    const committed = await request(t, `${org.appUrl}/releases/${d.id}/commit`, {
      cookie: (opts.commitAs ?? as).cookie,
      body: {
        keyId: opts.keyId ?? 'main',
        description: description.toString('base64'),
        rollback: rollback.toString('base64'),
        ...(!opts.unsigned && {
          descriptionSignature: org.key.sign(description),
          rollbackSignature: org.key.sign(rollback),
        }),
      },
    });
    expect(committed.status, await committed.clone().text()).toBe(opts.expectCommit ?? 200);
    return {
      commit: committed,
      id: d.id,
      sequence: d.sequence,
      launchSha256: file.sha256,
      bytes,
      description,
      rollback,
    };
  }

  /** Adds expo app `slug` (RSA key `main`) to the org's `shop` project; returns it as a target. */
  async function makeExpoApp(
    org: ReleaseOrg,
    slug = 'ex-app',
    platforms: ('android' | 'ios')[] = ['android', 'ios'],
  ): Promise<ReleaseOrg> {
    const owner = org.members.owner.cookie;
    const app = await request(t, `/v1/orgs/${org.slug}/projects/shop/apps`, {
      cookie: owner,
      body: { name: 'Expo', slug, framework: 'expo', platforms },
    });
    expect(app.status, await app.clone().text()).toBe(201);
    const appUrl = `/v1/orgs/${org.slug}/projects/shop/apps/${slug}`;
    const key = makeRsa();
    const registered = await request(t, `${appUrl}/keys`, {
      cookie: owner,
      body: { algorithm: 'rsa-v1_5-sha256', keyId: 'main', publicKey: key.publicKeyPem },
    });
    expect(registered.status, await registered.clone().text()).toBe(201);
    return { ...org, appUrl, key, protocol: 'expo' };
  }

  /** The app's public id (what devices put in their URLs). */
  async function publicIdOf(org: ReleaseOrg): Promise<string> {
    const res = await request(t, org.appUrl, { cookie: org.members.viewer.cookie });
    return ((await res.json()) as { id: string }).id;
  }

  const depUrl = (org: ReleaseOrg, o: DeployOptions) =>
    `${org.appUrl}/environments/${o.env ?? 'production'}/channels/${o.channel ?? 'default'}` +
    `/deployments/${o.platform ?? 'android'}/${o.runtimeVersion ?? '1.0.0'}`;

  /** Points a channel at a release (as the owner). */
  async function deploy(org: ReleaseOrg, releaseId: string, o: DeployOptions = {}): Promise<void> {
    const res = await request(t, depUrl(org, o), {
      method: 'PUT',
      cookie: org.members.owner.cookie,
      body: { releaseId, rolloutPercent: o.rolloutPercent ?? 100 },
    });
    expect(res.status, await res.clone().text()).toBe(200);
  }

  /** Rolls a deployment back to the embedded update (as the owner). */
  async function rollback(org: ReleaseOrg, o: DeployOptions = {}): Promise<void> {
    const res = await request(t, `${depUrl(org, o)}/rollback`, {
      cookie: org.members.owner.cookie,
      body: {},
    });
    expect(res.status, await res.clone().text()).toBe(200);
  }

  /** Creates a channel (as the owner). */
  async function makeChannel(org: ReleaseOrg, env: string, name: string): Promise<void> {
    const res = await request(t, `${org.appUrl}/environments/${env}/channels`, {
      cookie: org.members.owner.cookie,
      body: { name },
    });
    expect(res.status, await res.clone().text()).toBe(201);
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

  return {
    makeReleaseOrg,
    publish,
    openDraft,
    makeExpoApp,
    publicIdOf,
    deploy,
    rollback,
    makeChannel,
  };
}
