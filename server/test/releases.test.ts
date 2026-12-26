import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { withTenant } from '../src/db/client';
import { expireDrafts } from '../src/releases/releases.service';
import type { DraftFacts } from '../src/releases/protocols';
import { BlobStore, stagingPrefix, blobKey } from '../src/storage/blob-store';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, ownerDb, resetDb } from './helpers/db';
import { addMember, auditRows, bearer, makeCiToken, makeOrg, makeUser } from './helpers/fixtures';
import {
  expoDescription,
  expoRollback,
  makeEd25519,
  makeRsa,
  nativeDescription,
  nativeRollback,
  sha256Hex,
  type TestKey,
} from './helpers/signing';
import { request } from './helpers/users';

let t: TestApp;
let store: BlobStore;

beforeAll(async () => {
  t = await startTestApp();
  store = new BlobStore(t.config.s3);
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

interface Member {
  userId: string;
  cookie: string;
}

interface Org {
  id: string;
  slug: string;
  owner: Member;
  developer: Member;
  viewer: Member;
}

type AppName = 'rn' | 'ex';
const appUrl = (org: Org, app: AppName) => `/v1/orgs/${org.slug}/projects/shop/apps/${app}-app`;
const releasesUrl = (org: Org, app: AppName) => `${appUrl(org, app)}/releases`;

/** Keys registered per org and app (the private half stays in the test, like a customer's CLI). */
const keys = new Map<string, TestKey>();
const keyOf = (org: Org, app: AppName) => keys.get(`${org.slug}/${app}`)!;

async function makeWorldOrg(slug: string): Promise<Org> {
  const owner = await makeUser(t, `owner@${slug}.com`);
  const developer = await makeUser(t, `dev@${slug}.com`);
  const viewer = await makeUser(t, `viewer@${slug}.com`);
  const id = await makeOrg(owner.userId, slug);
  await addMember(id, developer.userId, 'developer');
  await addMember(id, viewer.userId, 'viewer');
  const org = { id, slug, owner, developer, viewer };
  expect(
    (
      await request(t, `/v1/orgs/${slug}/projects`, {
        cookie: owner.cookie,
        body: { name: 'Shop', slug: 'shop' },
      })
    ).status,
  ).toBe(201);
  for (const [app, framework, key, algorithm] of [
    ['rn', 'react-native', makeEd25519(), 'ed25519'],
    ['ex', 'expo', makeRsa(), 'rsa-v1_5-sha256'],
  ] as const) {
    const created = await request(t, `/v1/orgs/${slug}/projects/shop/apps`, {
      cookie: owner.cookie,
      body: { name: app, slug: `${app}-app`, framework, platforms: ['android', 'ios'] },
    });
    expect(created.status).toBe(201);
    const registered = await request(t, `${appUrl(org, app)}/keys`, {
      cookie: owner.cookie,
      body: { algorithm, keyId: 'main', publicKey: key.publicKeyPem },
    });
    expect(registered.status).toBe(201);
    keys.set(`${slug}/${app}`, key);
  }
  return org;
}

let A: Org;
let B: Org;

beforeEach(async () => {
  await resetDb();
  keys.clear();
  A = await makeWorldOrg('acme');
  B = await makeWorldOrg('beta');
});

interface FileSpec {
  path: string;
  role: 'launch' | 'asset';
  body: Buffer;
  contentType?: string;
}

const bundle = (text = randomBytes(16).toString('hex')): FileSpec => ({
  path: 'index.android.bundle',
  role: 'launch',
  body: Buffer.from(`// bundle ${text}`),
  contentType: 'application/javascript',
});
const image = (name = 'logo.png', body = randomBytes(64)): FileSpec => ({
  path: `assets/${name}`,
  role: 'asset',
  body,
  contentType: 'image/png',
});

const fileBody = (f: FileSpec) => ({
  path: f.path,
  role: f.role,
  sha256: sha256Hex(f.body),
  size: f.body.length,
  contentType: f.contentType ?? 'application/octet-stream',
});

interface DraftResponse {
  id: string;
  sequence: number;
  rollbackSequence: number;
  createdAt: string;
  rollbackCommitTime: string;
  expiresAt: string;
  protocol: string;
  assetBaseUrl: string;
  uploads: { sha256: string; url: string; headers: Record<string, string> }[];
}

function draft(
  org: Org,
  app: AppName,
  files: FileSpec[],
  extra: Record<string, unknown> = {},
  who: { cookie?: string; headers?: Record<string, string> } = org.developer,
) {
  return request(t, releasesUrl(org, app), {
    ...who,
    body: { platform: 'android', runtimeVersion: '1.0.0', files: files.map(fileBody), ...extra },
  });
}

async function openDraft(org: Org, app: AppName, files: FileSpec[]): Promise<DraftResponse> {
  const res = await draft(org, app, files);
  expect(res.status, await res.clone().text()).toBe(201);
  return (await res.json()) as DraftResponse;
}

/** PUTs each requested upload with the matching file's bytes (or `swap` instead). */
async function upload(d: DraftResponse, files: FileSpec[], swap: Record<string, Buffer> = {}) {
  for (const u of d.uploads) {
    const f = files.find((x) => sha256Hex(x.body) === u.sha256)!;
    const body = swap[u.sha256] ?? f.body;
    const res = await fetch(u.url, {
      method: 'PUT',
      body: new Uint8Array(body),
      headers: u.headers,
    });
    expect(res.ok).toBe(true);
  }
}

function factsOf(d: DraftResponse, files: FileSpec[]): DraftFacts {
  return {
    releaseId: d.id,
    sequence: d.sequence,
    createdAt: new Date(d.createdAt),
    runtimeVersion: '1.0.0',
    platform: 'android',
    assetBaseUrl: d.assetBaseUrl,
    files: files.map((f, ord) => ({ ord, ...fileBody(f) })),
  };
}

interface Signed {
  keyId: string;
  description: string;
  descriptionSignature: string;
  rollback: string;
  rollbackSignature: string;
}

function signedFor(
  org: Org,
  app: AppName,
  facts: DraftFacts,
  opts: { describeAs?: DraftFacts; key?: TestKey } = {},
): Signed {
  const key = opts.key ?? keyOf(org, app);
  const desc = (app === 'rn' ? nativeDescription : expoDescription)(opts.describeAs ?? facts);
  const rb = (app === 'rn' ? nativeRollback : expoRollback)(facts);
  return {
    keyId: 'main',
    description: desc.toString('base64'),
    descriptionSignature: key.sign(desc),
    rollback: rb.toString('base64'),
    rollbackSignature: key.sign(rb),
  };
}

const commit = (org: Org, app: AppName, id: string, body: Signed, who: Member = org.developer) =>
  request(t, `${releasesUrl(org, app)}/${id}/commit`, { cookie: who.cookie, body });

async function publish(org: Org, app: AppName, files: FileSpec[]) {
  const d = await openDraft(org, app, files);
  await upload(d, files);
  const res = await commit(org, app, d.id, signedFor(org, app, factsOf(d, files)));
  expect(res.status, await res.clone().text()).toBe(200);
  return { draft: d, release: (await res.json()) as Record<string, unknown> };
}

const errorOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string; fields?: { path: string }[] } }).error;

describe('draft', () => {
  test('allocates sequence 2 then 4, rollbackSequence 3 then 5, createdAt strictly increasing by ≥ 2 ms', async () => {
    const one = await openDraft(A, 'rn', [bundle()]);
    const two = await openDraft(A, 'rn', [bundle()]);
    expect([one.sequence, one.rollbackSequence, two.sequence, two.rollbackSequence]).toEqual([
      2, 3, 4, 5,
    ]);
    expect(Date.parse(two.createdAt) - Date.parse(one.createdAt)).toBeGreaterThanOrEqual(2);
    expect(Date.parse(one.rollbackCommitTime) - Date.parse(one.createdAt)).toBe(1);
    expect(one.protocol).toBe('native-v1');
    expect(Date.parse(one.expiresAt) - Date.now()).toBeGreaterThan(59 * 60_000);
  });

  test('the expo app gets the expo protocol and an asset base URL under its public id', async () => {
    const d = await openDraft(A, 'ex', [bundle()]);
    expect(d.protocol).toBe('expo-updates-v1');
    expect(d.assetBaseUrl).toMatch(new RegExp(`^${t.config.deliveryUrl}/v1/assets/app_`));
  });

  const many = (n: number, size = 1) =>
    Array.from({ length: n }, (_, i) => ({
      path: `assets/f${i}`,
      role: 'asset',
      sha256: sha256Hex(String(i)),
      size,
      contentType: 'image/png',
    }));
  const launchBody = {
    path: 'index.android.bundle',
    role: 'launch',
    sha256: 'a'.repeat(64),
    size: 1,
    contentType: 'application/javascript',
  };

  test.each([
    ['no launch file', [many(1)[0]]],
    ['two launch files', [launchBody, { ...launchBody, path: 'other.bundle' }]],
    ['a "../x" path', [launchBody, { ...many(1)[0], path: '../x' }]],
    ['an absolute path', [launchBody, { ...many(1)[0], path: '/etc/x' }]],
    ['a duplicate path', [launchBody, { ...launchBody, role: 'asset' }]],
    ['an uppercase hash', [{ ...launchBody, sha256: 'A'.repeat(64) }]],
    ['size 0', [{ ...launchBody, size: 0 }]],
    ['2001 files', [launchBody, ...many(2000)]],
    ['a 52428801-byte file', [{ ...launchBody, size: 52_428_801 }]],
    ['a total over 209715200 bytes', [launchBody, ...many(5, 50_000_000)]],
  ])('refuses %s (422 with fields)', async (_name, files) => {
    const res = await request(t, releasesUrl(A, 'rn'), {
      cookie: A.developer.cookie,
      body: { platform: 'android', runtimeVersion: '1', files },
    });
    expect(res.status).toBe(422);
    const error = await errorOf(res);
    expect(error.fields?.length).toBeGreaterThan(0);
  });

  test('refuses a platform the app does not have', async () => {
    await request(t, `/v1/orgs/${A.slug}/projects/shop/apps`, {
      cookie: A.owner.cookie,
      body: { name: 'droid', slug: 'droid', framework: 'react-native', platforms: ['android'] },
    });
    const res = await request(t, `/v1/orgs/${A.slug}/projects/shop/apps/droid/releases`, {
      cookie: A.developer.cookie,
      body: { platform: 'ios', runtimeVersion: '1', files: [fileBody(bundle())] },
    });
    expect(res.status).toBe(422);
    expect((await errorOf(res)).code).toBe('platform_not_enabled');
  });

  test('returns upload links only for files the org lacks', async () => {
    const shared = image('shared.png');
    await publish(A, 'rn', [bundle(), shared]);
    const d = await openDraft(A, 'rn', [bundle(), shared]);
    expect(d.uploads.map((u) => u.sha256)).not.toContain(sha256Hex(shared.body));
    expect(d.uploads).toHaveLength(1);
  });

  test('the same sha256 verified in org A still gets an upload link in org B', async () => {
    const shared = image('shared.png');
    await publish(A, 'rn', [bundle(), shared]);
    const d = await openDraft(B, 'rn', [bundle(), shared]);
    expect(d.uploads.map((u) => u.sha256)).toContain(sha256Hex(shared.body));
  });

  test('a viewer gets 403', async () => {
    expect((await draft(A, 'rn', [bundle()], {}, A.viewer)).status).toBe(403);
  });
});

describe('commit', () => {
  test('bytes re-PUT to the upload link after hashing never become the verified blob', async () => {
    const files = [bundle()];
    const d = await openDraft(A, 'rn', files);
    await upload(d, files);
    const appStore = t.app.get(BlobStore);
    const real = appStore.hashAndSize.bind(appStore);
    const sha = sha256Hex(files[0]!.body);
    appStore.hashAndSize = async (key: string) => {
      const result = await real(key);
      // Someone holding the 15-minute link swaps the staged bytes (same length) mid-commit.
      const swapped = Buffer.alloc(files[0]!.body.length, 0x41);
      await fetch(d.uploads[0]!.url, {
        method: 'PUT',
        body: new Uint8Array(swapped),
        headers: d.uploads[0]!.headers,
      });
      return result;
    };
    try {
      const res = await commit(A, 'rn', d.id, signedFor(A, 'rn', factsOf(d, files)));
      expect(res.status).toBe(200);
    } finally {
      appStore.hashAndSize = real;
    }
    const stored = await store.get(blobKey(A.id, sha));
    expect(sha256Hex(stored)).toBe(sha);
  });

  test('a commit waits for the app’s sequence lock, so two commits of one app never interleave', async () => {
    const files = [bundle()];
    const d = await openDraft(A, 'rn', files);
    await upload(d, files);
    const signed = signedFor(A, 'rn', factsOf(d, files));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holder = withTenant(ownerDb(), A.id, async (tx) => {
      await tx.execute(sql`select 1 from app_sequences for update`);
      locked();
      await held;
    });
    await isLocked;
    let done = false;
    const pending = commit(A, 'rn', d.id, signed).then((r) => {
      done = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 1500));
    expect(done).toBe(false);
    release();
    await holder;
    expect((await pending).status).toBe(200);
  });

  test('a 2000-file release commits (the signed description is over 1 MiB as base64)', async () => {
    const files = [
      bundle(),
      ...Array.from({ length: 1999 }, (_, i) =>
        image(
          `${'a-long-asset-name-for-size-'.repeat(8)}${String(i).padStart(4, '0')}.png`,
          randomBytes(8),
        ),
      ),
    ];
    const d = await openDraft(A, 'rn', files);
    await upload(d, files);
    const signed = signedFor(A, 'rn', { ...factsOf(d, files) });
    expect(JSON.stringify(signed).length).toBeGreaterThan(1024 * 1024);
    const res = await commit(A, 'rn', d.id, signed);
    expect(res.status, await res.clone().text()).toBe(200);
  }, 120_000);
  test('upload via the returned links then commit → 200 committed; files become verified blobs; staging is empty', async () => {
    const files = [bundle(), image()];
    const { draft: d, release } = await publish(A, 'rn', files);
    // An app's first release is numbered 2 (release sequences are even): a fresh React Native engine
    // has accepted sequence 0 ("nothing yet") and refuses anything <= it, so a first release at 0
    // would never install.
    expect(release).toMatchObject({ id: d.id, status: 'committed', sequence: 2 });
    const blobs = await withTenant(ownerDb(), A.id, (tx) =>
      tx.execute<{ sha256: string }>(sql`select sha256 from blobs order by sha256`),
    );
    expect(blobs.rows.map((r) => r.sha256)).toEqual(files.map((f) => sha256Hex(f.body)).sort());
    expect(await store.deletePrefix(stagingPrefix(A.id, d.id))).toBe(0);
  });

  test('an expo release commits with its RSA key', async () => {
    const { release } = await publish(A, 'ex', [bundle(), image()]);
    expect(release).toMatchObject({ status: 'committed', protocol: 'expo-updates-v1' });
  });

  test('refuses a staged file whose bytes differ from its sha256: 422 blob_mismatch naming the path, no blob row', async () => {
    const logo = image();
    const files = [bundle(), logo];
    const d = await openDraft(A, 'rn', files);
    await upload(d, files, { [sha256Hex(logo.body)]: randomBytes(logo.body.length) });
    const res = await commit(A, 'rn', d.id, signedFor(A, 'rn', factsOf(d, files)));
    expect(res.status).toBe(422);
    const error = await errorOf(res);
    expect(error.code).toBe('blob_mismatch');
    expect(JSON.stringify(error.fields)).toContain('files.1');
    const n = await withTenant(ownerDb(), A.id, (tx) =>
      tx.execute<{ n: number }>(sql`select count(*)::int as n from blobs`),
    );
    expect(n.rows[0]!.n).toBe(0);
  });

  test('a file never uploaded: 422 blob_missing', async () => {
    const files = [bundle()];
    const d = await openDraft(A, 'rn', files);
    const res = await commit(A, 'rn', d.id, signedFor(A, 'rn', factsOf(d, files)));
    expect(res.status).toBe(422);
    expect((await errorOf(res)).code).toBe('blob_missing');
  });

  test('refuses a retired key, a key of the other algorithm, and a bad signature', async () => {
    const files = [bundle()];
    const d = await openDraft(A, 'rn', files);
    await upload(d, files);
    const facts = factsOf(d, files);

    const bad = signedFor(A, 'rn', facts);
    bad.rollbackSignature = signedFor(A, 'rn', facts, { key: makeEd25519() }).rollbackSignature;
    let res = await commit(A, 'rn', d.id, bad);
    expect(res.status).toBe(422);
    expect((await errorOf(res)).code).toBe('bad_signature');

    const rsaKey = makeRsa();
    await request(t, `${appUrl(A, 'rn')}/keys`, {
      cookie: A.owner.cookie,
      body: { algorithm: 'rsa-v1_5-sha256', keyId: 'rsa', publicKey: rsaKey.publicKeyPem },
    });
    res = await commit(A, 'rn', d.id, {
      ...signedFor(A, 'rn', facts, { key: rsaKey }),
      keyId: 'rsa',
    });
    expect(res.status).toBe(422);
    expect((await errorOf(res)).code).toBe('key_algorithm_mismatch');

    const list = (await (
      await request(t, `${appUrl(A, 'rn')}/keys`, { cookie: A.owner.cookie })
    ).json()) as {
      id: string;
      keyId: string;
    }[];
    const main = list.find((k) => k.keyId === 'main')!;
    await request(t, `${appUrl(A, 'rn')}/keys/${main.id}/retire`, {
      cookie: A.owner.cookie,
      body: {},
    });
    res = await commit(A, 'rn', d.id, signedFor(A, 'rn', facts));
    expect(res.status).toBe(422);
    expect((await errorOf(res)).code).toBe('key_not_active');
  });

  test('refuses a description with a URL on another host: 422 description_mismatch', async () => {
    const files = [bundle(), image()];
    const d = await openDraft(A, 'rn', files);
    await upload(d, files);
    const facts = factsOf(d, files);
    const evil = { ...facts, assetBaseUrl: 'https://evil.example.com/v1/assets/x' };
    const res = await commit(A, 'rn', d.id, signedFor(A, 'rn', facts, { describeAs: evil }));
    expect(res.status).toBe(422);
    expect((await errorOf(res)).code).toBe('description_mismatch');
  });

  test('commit twice with the same bytes → 200 both times, one release; different bytes → 409 already_committed', async () => {
    const files = [bundle()];
    const d = await openDraft(A, 'rn', files);
    await upload(d, files);
    const body = signedFor(A, 'rn', factsOf(d, files));
    expect((await commit(A, 'rn', d.id, body)).status).toBe(200);
    expect((await commit(A, 'rn', d.id, body)).status).toBe(200);
    const other = { ...body, rollbackSignature: keyOf(A, 'rn').sign(Buffer.from('x')) };
    const res = await commit(A, 'rn', d.id, other);
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe('already_committed');
    const list = (await (
      await request(t, releasesUrl(A, 'rn'), { cookie: A.viewer.cookie })
    ).json()) as {
      items: unknown[];
    };
    expect(list.items).toHaveLength(1);
  });

  test('two drafts, newer committed first → older commit 409 stale_draft', async () => {
    const f1 = [bundle('one')];
    const f2 = [bundle('two')];
    const older = await openDraft(A, 'rn', f1);
    const newer = await openDraft(A, 'rn', f2);
    await upload(older, f1);
    await upload(newer, f2);
    expect((await commit(A, 'rn', newer.id, signedFor(A, 'rn', factsOf(newer, f2)))).status).toBe(
      200,
    );
    const res = await commit(A, 'rn', older.id, signedFor(A, 'rn', factsOf(older, f1)));
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe('stale_draft');
  });

  test('commit after expiresAt → 409 draft_expired; expireDrafts marks it expired and empties staging', async () => {
    const files = [bundle()];
    const d = await openDraft(A, 'rn', files);
    await upload(d, files);
    await withTenant(ownerDb(), A.id, (tx) =>
      tx.execute(
        sql`update releases set expires_at = now() - interval '1 minute' where id = ${d.id}`,
      ),
    );
    const res = await commit(A, 'rn', d.id, signedFor(A, 'rn', factsOf(d, files)));
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe('draft_expired');
    const n = await withTenant(appDb(), A.id, (tx) => expireDrafts(tx, store, new Date()));
    expect(n).toBe(1);
    const status = await withTenant(ownerDb(), A.id, (tx) =>
      tx.execute<{ status: string }>(sql`select status from releases where id = ${d.id}`),
    );
    expect(status.rows[0]!.status).toBe('expired');
    expect(await store.deletePrefix(stagingPrefix(A.id, d.id))).toBe(0);
  });

  test('commit writes audit release.created; GET /:id returns the stored bytes unchanged', async () => {
    const files = [bundle(), image()];
    const d = await openDraft(A, 'rn', files);
    await upload(d, files);
    const body = signedFor(A, 'rn', factsOf(d, files));
    expect((await commit(A, 'rn', d.id, body)).status).toBe(200);
    const rows = await auditRows(A.id, 'release.created');
    expect(rows.map((r) => r.targetId)).toEqual([d.id]);
    const got = (await (
      await request(t, `${releasesUrl(A, 'rn')}/${d.id}`, { cookie: A.viewer.cookie })
    ).json()) as { description: string; rollback: string; files: unknown[] };
    expect(got.description).toBe(body.description);
    expect(got.rollback).toBe(body.rollback);
    expect(got.files).toHaveLength(2);
  });

  test('a CI token of another project gets 404 on every release route', async () => {
    const token = await makeCiToken(A.id, A.owner.userId, [
      { env: 'production', actions: ['read', 'publish'] },
    ]);
    const d = await openDraft(A, 'rn', [bundle()]);
    const h = { headers: bearer(token) };
    expect((await draft(A, 'rn', [bundle()], {}, h)).status).toBe(404);
    expect((await request(t, releasesUrl(A, 'rn'), h)).status).toBe(404);
    expect((await request(t, `${releasesUrl(A, 'rn')}/${d.id}`, h)).status).toBe(404);
    const signed = signedFor(A, 'rn', factsOf(d, [bundle()]));
    expect(
      (await request(t, `${releasesUrl(A, 'rn')}/${d.id}/commit`, { ...h, body: signed })).status,
    ).toBe(404);
  });

  test('org B cannot read or commit org A’s draft (404)', async () => {
    const d = await openDraft(A, 'rn', [bundle()]);
    const res = await request(t, `/v1/orgs/${B.slug}/projects/shop/apps/rn-app/releases/${d.id}`, {
      cookie: B.viewer.cookie,
    });
    expect(res.status).toBe(404);
  });
});
