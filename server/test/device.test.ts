import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, ownerDb, resetDb } from './helpers/db';
import { bearer, makePat, makeUser } from './helpers/fixtures';
import { request } from './helpers/users';

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp();
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

let alice: { userId: string; cookie: string };

beforeEach(async () => {
  await resetDb();
  alice = await makeUser(t, 'alice@example.com');
});

interface DeviceCode {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

async function newCode(body: Record<string, unknown> = {}): Promise<DeviceCode> {
  const res = await request(t, '/v1/device/code', { body });
  expect(res.status).toBe(200);
  return (await res.json()) as DeviceCode;
}

const poll = (deviceCode: string) =>
  request(t, '/v1/device/token', { body: { device_code: deviceCode } });

/** Polls as a client that waited its 5-second interval (the last poll is aged in the database). */
async function pollLater(deviceCode: string): Promise<Response> {
  await ownerDb().execute(
    sql`update device_codes set last_polled_at = last_polled_at - interval '6 seconds'`,
  );
  return poll(deviceCode);
}

const decide = (
  userCode: string,
  decision: string,
  who: { cookie?: string; headers?: Record<string, string> } = alice,
) => request(t, '/v1/device/approve', { ...who, body: { user_code: userCode, decision } });

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

describe('device code', () => {
  test('is a device code and an XXXX-XXXX user code, valid 10 minutes, polled every 5 s', async () => {
    const code = await newCode();
    expect(code).toEqual({
      device_code: expect.any(String),
      user_code: expect.stringMatching(
        /^[BCDFGHJKLMNPQRSTVWXZ2-9]{4}-[BCDFGHJKLMNPQRSTVWXZ2-9]{4}$/,
      ),
      verification_uri: `${t.config.dashboardUrl}/device`,
      verification_uri_complete: `${t.config.dashboardUrl}/device?user_code=${code.user_code}`,
      expires_in: 600,
      interval: 5,
    });
    expect(code.device_code.length).toBeGreaterThanOrEqual(43);
  });

  test('both codes are stored hashed only', async () => {
    const code = await newCode({ clientName: 'ota CLI on laptop' });
    const { rows } = await ownerDb().execute(
      sql`select device_code_hash, row_to_json(d)::text as t from device_codes d`,
    );
    const row = rows[0] as { device_code_hash: string; t: string };
    expect(row.device_code_hash).toBe(sha256(code.device_code));
    expect(row.t).not.toContain(code.device_code);
    expect(row.t).not.toContain(code.user_code.replace('-', ''));
    expect(row.t).not.toContain(code.user_code);
  });

  test('a clientName longer than 100 characters is 422', async () => {
    const res = await request(t, '/v1/device/code', { body: { clientName: 'x'.repeat(101) } });
    expect(res.status).toBe(422);
  });

  test('10 codes a minute per IP, then 429', async () => {
    for (let i = 0; i < 10; i++) await newCode();
    const res = await request(t, '/v1/device/code', { body: {} });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await res.json()).toMatchObject({ error: { code: 'rate_limited' } });
  });

  test('with OTA_TRUST_PROXY naming the proxy, each client behind it has its own limit', async () => {
    // The test client connects over loopback, so loopback plays the proxy.
    const proxied = await startTestApp({ OTA_TRUST_PROXY: 'loopback' });
    try {
      const ask = (ip: string) =>
        request(proxied, '/v1/device/code', {
          body: {},
          headers: { 'x-forwarded-for': ip },
        }).then(async (res) => {
          await res.arrayBuffer();
          return res.status;
        });
      for (let i = 0; i < 10; i++) expect(await ask('203.0.113.1')).toBe(200);
      expect(await ask('203.0.113.1')).toBe(429);
      expect(await ask('203.0.113.2')).toBe(200);
    } finally {
      await proxied.close();
    }
  });
});

describe('polling and approval', () => {
  test('before approval, a poll is authorization_pending', async () => {
    const code = await newCode();
    const res = await poll(code.device_code);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'authorization_pending' });
  });

  test('polling twice within 5 s is slow_down', async () => {
    const code = await newCode();
    await poll(code.device_code);
    const res = await poll(code.device_code);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'slow_down' });
    expect(await (await pollLater(code.device_code)).json()).toEqual({
      error: 'authorization_pending',
    });
  });

  test('approved by a session, the next poll gets a personal token once; it works on /v1/me', async () => {
    const code = await newCode({ clientName: 'ota CLI on laptop' });
    await poll(code.device_code);
    const approve = await decide(code.user_code, 'approve');
    expect(approve.status).toBe(204);

    const res = await pollLater(code.device_code);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { access_token: string };
    expect(body).toEqual({
      access_token: expect.stringMatching(/^ota_pat_[0-9A-Za-z]{43}$/),
      token_type: 'bearer',
      expires_in: 7_776_000,
    });

    const second = await pollLater(code.device_code);
    expect(second.status).toBe(400);
    expect(await second.json()).toEqual({ error: 'expired_token' });

    const me = await request(t, '/v1/me', { headers: bearer(body.access_token) });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ user: { id: alice.userId } });

    const { rows } = await ownerDb().execute(
      sql`select name, token_hash, token_prefix, expires_at > now() + interval '89 days 23 hours' as long,
                 expires_at <= now() + interval '90 days' as bounded
            from personal_tokens where user_id = ${alice.userId}`,
    );
    expect(rows).toEqual([
      {
        name: 'ota CLI on laptop',
        token_hash: sha256(body.access_token),
        token_prefix: body.access_token.slice(0, 8),
        long: true,
        bounded: true,
      },
    ]);
    const events = await ownerDb().execute(
      sql`select action, details from security_events where user_id = ${alice.userId}`,
    );
    expect(events.rows).toEqual([
      {
        action: 'pat.created',
        details: { tokenId: expect.stringMatching(/^pat_/), name: 'ota CLI on laptop' },
      },
    ]);
  });

  test('two polls at the same moment after approval issue one token', async () => {
    const code = await newCode();
    await decide(code.user_code, 'approve');
    const results = await Promise.all([poll(code.device_code), poll(code.device_code)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    const { rows } = await ownerDb().execute(sql`select count(*)::int as n from personal_tokens`);
    expect(rows[0]).toEqual({ n: 1 });
  });

  test('without a clientName the token is named ota CLI', async () => {
    const code = await newCode();
    await decide(code.user_code, 'approve');
    expect((await poll(code.device_code)).status).toBe(200);
    const { rows } = await ownerDb().execute(sql`select name from personal_tokens`);
    expect(rows).toEqual([{ name: 'ota CLI' }]);
  });

  test('the user code is matched without regard to case or the hyphen', async () => {
    const code = await newCode();
    const res = await decide(code.user_code.replace('-', '').toLowerCase(), 'approve');
    expect(res.status).toBe(204);
    expect((await poll(code.device_code)).status).toBe(200);
  });

  test('denied, a poll is access_denied and no token exists', async () => {
    const code = await newCode();
    expect((await decide(code.user_code, 'deny')).status).toBe(204);
    const res = await poll(code.device_code);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'access_denied' });
    const { rows } = await ownerDb().execute(sql`select count(*)::int as n from personal_tokens`);
    expect(rows[0]).toEqual({ n: 0 });
  });

  test('a user code is decided once: deciding again is 404', async () => {
    const code = await newCode();
    expect((await decide(code.user_code, 'deny')).status).toBe(204);
    expect((await decide(code.user_code, 'approve')).status).toBe(404);
    expect(await (await poll(code.device_code)).json()).toEqual({ error: 'access_denied' });
  });

  test('after 10 minutes a poll is expired_token, and the user code is 404', async () => {
    const code = await newCode();
    await ownerDb().execute(sql`update device_codes set expires_at = now() - interval '1 second'`);
    const res = await poll(code.device_code);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'expired_token' });
    expect((await decide(code.user_code, 'approve')).status).toBe(404);
  });

  test('approved but not collected within 10 minutes, a poll is expired_token', async () => {
    const code = await newCode();
    await decide(code.user_code, 'approve');
    await ownerDb().execute(sql`update device_codes set expires_at = now() - interval '1 second'`);
    expect(await (await poll(code.device_code)).json()).toEqual({ error: 'expired_token' });
  });

  test('an unknown device code is expired_token', async () => {
    const res = await poll('not-a-device-code');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'expired_token' });
  });

  test('a personal token cannot approve: 403', async () => {
    const code = await newCode();
    const res = await decide(code.user_code, 'approve', {
      headers: bearer(await makePat(alice.userId)),
    });
    expect(res.status).toBe(403);
    expect(await (await poll(code.device_code)).json()).toEqual({
      error: 'authorization_pending',
    });
  });

  test('a session whose email is unverified cannot approve: 403 email_unverified', async () => {
    const code = await newCode();
    const bob = await makeUser(t, 'bob@example.com');
    await ownerDb().execute(sql`update "user" set email_verified = false where id = ${bob.userId}`);
    const res = await decide(code.user_code, 'approve', bob);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: { code: 'email_unverified', message: expect.any(String) },
    });
    expect(await (await poll(code.device_code)).json()).toEqual({
      error: 'authorization_pending',
    });
  });

  test('without a session, approving is 401', async () => {
    const code = await newCode();
    expect((await decide(code.user_code, 'approve', {})).status).toBe(401);
  });

  test('a wrong user code is 404', async () => {
    await newCode();
    const res = await decide('BCDF-GHJK', 'approve');
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 'not_found' } });
  });

  test('a decision other than approve or deny is 422', async () => {
    const code = await newCode();
    expect((await decide(code.user_code, 'maybe')).status).toBe(422);
  });
});

describe('wrong user codes are rate-limited (spec 5.5(4), final review finding 2)', () => {
  const WRONG = ['BCDF-GHJK', 'BCDF-GHJM', 'BCDF-GHJN', 'BCDF-GHJP', 'BCDF-GHJQ', 'BCDF-GHJR'];

  test('5 wrong codes per user in 10 minutes, then 429 even for the right code', async () => {
    const code = await newCode();
    for (const wrong of WRONG.slice(0, 5))
      expect((await decide(wrong, 'approve')).status).toBe(404);

    const limited = await decide(code.user_code, 'approve');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await limited.json()).toMatchObject({ error: { code: 'rate_limited' } });

    // Someone else is not held back by alice's misses (same IP, below its limit).
    const bob = await makeUser(t, 'bob@example.com');
    expect((await decide(code.user_code, 'approve', bob)).status).toBe(204);

    // Once the 10-minute window has passed (aged in the database), alice may try again.
    await ownerDb().execute(
      sql`update rate_limit_hits set window_start = window_start - interval '11 minutes'`,
    );
    expect((await decide(WRONG[5]!, 'approve')).status).toBe(404);
  });

  test('a right code does not count: approving many codes is never limited', async () => {
    for (let i = 0; i < 6; i++) {
      const code = await newCode();
      expect((await decide(code.user_code, i % 2 ? 'deny' : 'approve')).status).toBe(204);
    }
  });

  test('10 wrong codes per IP in 10 minutes, then 429 for every user from it', async () => {
    // The test client connects over loopback, so loopback plays the proxy.
    const proxied = await startTestApp({ OTA_TRUST_PROXY: 'loopback' });
    try {
      const from = (ip: string, who: { cookie: string }, userCode: string) =>
        request(proxied, '/v1/device/approve', {
          cookie: who.cookie,
          headers: { 'x-forwarded-for': ip },
          body: { user_code: userCode, decision: 'approve' },
        }).then(async (res) => {
          await res.arrayBuffer();
          return res.status;
        });
      const users = [
        await makeUser(proxied, 'u1@example.com'),
        await makeUser(proxied, 'u2@example.com'),
        await makeUser(proxied, 'u3@example.com'),
      ];
      for (const who of users.slice(0, 2)) {
        for (const wrong of WRONG.slice(0, 5))
          expect(await from('203.0.113.1', who, wrong)).toBe(404);
      }
      expect(await from('203.0.113.1', users[2]!, WRONG[0]!)).toBe(429);
      expect(await from('203.0.113.2', users[2]!, WRONG[0]!)).toBe(404);
    } finally {
      await proxied.close();
    }
  });
});

describe('ota logout', () => {
  test('the personal token revokes itself; the next request with it is 401', async () => {
    const code = await newCode();
    await decide(code.user_code, 'approve');
    const { access_token: token } = (await (await poll(code.device_code)).json()) as {
      access_token: string;
    };
    const list = await request(t, '/v1/me/tokens', { headers: bearer(token) });
    const { items } = (await list.json()) as { items: { id: string; current: boolean }[] };
    const self = items.find((i) => i.current)!;

    const res = await request(t, `/v1/me/tokens/${self.id}`, {
      headers: bearer(token),
      method: 'DELETE',
    });
    expect(res.status).toBe(204);
    const after = await request(t, '/v1/me', { headers: bearer(token) });
    expect(after.status).toBe(401);
    const { rows } = await ownerDb().execute(
      sql`select action from security_events where user_id = ${alice.userId} order by created_at`,
    );
    expect(rows).toEqual([{ action: 'pat.created' }, { action: 'pat.revoked' }]);
  });
});
