import { randomBytes } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { ConfigError, loadConfig } from '../src/config';
import { testEnv } from './helpers/env';

function envWith(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return { ...testEnv(), ...overrides };
}

function configErrorOf(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return err as ConfigError;
  }
  throw new Error('expected a ConfigError');
}

describe('OTA_SECRET_KEY', () => {
  test('missing is a ConfigError naming the variable', () => {
    const err = configErrorOf(() => loadConfig(envWith({ OTA_SECRET_KEY: undefined })));
    expect(err.message).toContain('OTA_SECRET_KEY');
  });

  test('empty is a ConfigError naming the variable', () => {
    const err = configErrorOf(() => loadConfig(envWith({ OTA_SECRET_KEY: '' })));
    expect(err.message).toContain('OTA_SECRET_KEY');
  });

  test('under 32 bytes is a ConfigError naming the variable (base64 and hex)', () => {
    const shortBase64 = randomBytes(31).toString('base64');
    const shortHex = randomBytes(31).toString('hex');
    expect(
      configErrorOf(() => loadConfig(envWith({ OTA_SECRET_KEY: shortBase64 }))).message,
    ).toContain('OTA_SECRET_KEY');
    expect(
      configErrorOf(() => loadConfig(envWith({ OTA_SECRET_KEY: shortHex }))).message,
    ).toContain('OTA_SECRET_KEY');
  });

  test('neither base64 nor hex is a ConfigError naming the variable', () => {
    const err = configErrorOf(() =>
      loadConfig(envWith({ OTA_SECRET_KEY: 'not a key!'.repeat(8) })),
    );
    expect(err.message).toContain('OTA_SECRET_KEY');
  });

  test('accepts 32-byte base64 and decodes it', () => {
    const key = randomBytes(32);
    const config = loadConfig(envWith({ OTA_SECRET_KEY: key.toString('base64') }));
    expect(config.secretKey.equals(key)).toBe(true);
  });

  test('accepts 64-char hex and decodes it', () => {
    const key = randomBytes(32);
    const config = loadConfig(envWith({ OTA_SECRET_KEY: key.toString('hex') }));
    expect(config.secretKey.equals(key)).toBe(true);
  });

  test('the error never echoes the key value', () => {
    const shortKey = randomBytes(16).toString('hex');
    const err = configErrorOf(() => loadConfig(envWith({ OTA_SECRET_KEY: shortKey })));
    expect(err.message).not.toContain(shortKey);
  });
});

describe('database URLs', () => {
  test('DATABASE_URL and DATABASE_OWNER_URL are required', () => {
    const err = configErrorOf(() =>
      loadConfig(envWith({ DATABASE_URL: undefined, DATABASE_OWNER_URL: undefined })),
    );
    expect(err.message).toContain('DATABASE_URL');
    expect(err.message).toContain('DATABASE_OWNER_URL');
  });

  test('are read from the environment', () => {
    const config = loadConfig(
      envWith({ DATABASE_URL: 'postgres://a@h/db', DATABASE_OWNER_URL: 'postgres://o@h/db' }),
    );
    expect(config.databaseUrl).toBe('postgres://a@h/db');
    expect(config.databaseOwnerUrl).toBe('postgres://o@h/db');
  });
});

test('URLs default to the local stack', () => {
  const config = loadConfig(
    envWith({ OTA_PUBLIC_URL: undefined, OTA_DASHBOARD_URL: undefined, SMTP_URL: undefined }),
  );
  expect(config.publicUrl).toBe('http://localhost:4000');
  expect(config.dashboardUrl).toBe('http://localhost:3000');
  expect(config.smtpUrl).toBe('smtp://localhost:1025');
});

test('an invalid OTA_PUBLIC_URL is a ConfigError naming the variable', () => {
  const err = configErrorOf(() => loadConfig(envWith({ OTA_PUBLIC_URL: 'not a url' })));
  expect(err.message).toContain('OTA_PUBLIC_URL');
});

describe('OAuth providers', () => {
  const none = {
    GOOGLE_CLIENT_ID: undefined,
    GOOGLE_CLIENT_SECRET: undefined,
    GITHUB_CLIENT_ID: undefined,
    GITHUB_CLIENT_SECRET: undefined,
  };

  test('are undefined when unset', () => {
    const config = loadConfig(envWith(none));
    expect(config.google).toBeUndefined();
    expect(config.github).toBeUndefined();
  });

  test('are undefined when only the id or only the secret is set (or a value is empty)', () => {
    expect(loadConfig(envWith({ ...none, GOOGLE_CLIENT_ID: 'gid' })).google).toBeUndefined();
    expect(
      loadConfig(envWith({ ...none, GOOGLE_CLIENT_SECRET: 'gsecret' })).google,
    ).toBeUndefined();
    expect(loadConfig(envWith({ ...none, GITHUB_CLIENT_ID: 'hid' })).github).toBeUndefined();
    expect(
      loadConfig(envWith({ ...none, GITHUB_CLIENT_SECRET: 'hsecret' })).github,
    ).toBeUndefined();
    expect(
      loadConfig(envWith({ ...none, GITHUB_CLIENT_ID: 'hid', GITHUB_CLIENT_SECRET: '' })).github,
    ).toBeUndefined();
  });

  test('are set when both id and secret are set', () => {
    const config = loadConfig(
      envWith({
        GOOGLE_CLIENT_ID: 'gid',
        GOOGLE_CLIENT_SECRET: 'gsecret',
        GITHUB_CLIENT_ID: 'hid',
        GITHUB_CLIENT_SECRET: 'hsecret',
      }),
    );
    expect(config.google).toEqual({ clientId: 'gid', clientSecret: 'gsecret' });
    expect(config.github).toEqual({ clientId: 'hid', clientSecret: 'hsecret' });
  });
});

describe('secureCookies', () => {
  test('is false for http://localhost', () => {
    expect(loadConfig(envWith({ OTA_PUBLIC_URL: 'http://localhost:4000' })).secureCookies).toBe(
      false,
    );
  });

  test('is true for https', () => {
    expect(loadConfig(envWith({ OTA_PUBLIC_URL: 'https://ota.example' })).secureCookies).toBe(true);
  });

  test('follows the scheme: plain http is never secure, whatever the host', () => {
    for (const url of [
      'http://api.ota.localhost:8080',
      'http://localhost.example',
      'http://10.0.2.2',
    ]) {
      expect(loadConfig(envWith({ OTA_PUBLIC_URL: url })).secureCookies).toBe(false);
    }
    expect(
      loadConfig(envWith({ OTA_PUBLIC_URL: 'https://api.thedev.dpdns.org' })).secureCookies,
    ).toBe(true);
  });
});

describe('OTA_TRUST_PROXY', () => {
  test('defaults to no trusted proxy', () => {
    expect(loadConfig(envWith({ OTA_TRUST_PROXY: undefined })).trustProxy).toEqual([]);
    expect(loadConfig(envWith({ OTA_TRUST_PROXY: '' })).trustProxy).toEqual([]);
  });

  test('lists the trusted proxies: IPs, CIDRs and the named ranges', () => {
    expect(
      loadConfig(envWith({ OTA_TRUST_PROXY: 'loopback, 10.0.0.0/8,192.0.2.7, fd00::/8' }))
        .trustProxy,
    ).toEqual(['loopback', '10.0.0.0/8', '192.0.2.7', 'fd00::/8']);
  });

  test('anything else, such as true (trust anyone) or a hop count, is a ConfigError naming the variable', () => {
    for (const value of ['true', '1', '10.0.0.0/33', '10.0.0.1/8/8', 'loopback,', 'proxy.local']) {
      expect(
        configErrorOf(() => loadConfig(envWith({ OTA_TRUST_PROXY: value }))).message,
      ).toContain('OTA_TRUST_PROXY');
    }
  });
});

test('loadConfig reads process.env by default', () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, testEnv(), { OTA_PUBLIC_URL: 'https://from-process.example' });
    expect(loadConfig().publicUrl).toBe('https://from-process.example');
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});

describe('S3 storage', () => {
  test('loads S3 settings and defaults forcePathStyle to true, region to us-east-1', () => {
    const config = loadConfig(
      envWith({
        S3_ENDPOINT: 'http://127.0.0.1:8333',
        S3_BUCKET: 'b',
        S3_ACCESS_KEY_ID: 'k',
        S3_SECRET_ACCESS_KEY: 's',
        S3_REGION: undefined,
        S3_FORCE_PATH_STYLE: undefined,
      }),
    );
    expect(config.s3).toEqual({
      endpoint: 'http://127.0.0.1:8333',
      publicEndpoint: 'http://127.0.0.1:8333',
      bucket: 'b',
      accessKeyId: 'k',
      secretAccessKey: 's',
      region: 'us-east-1',
      forcePathStyle: true,
    });
  });

  test('S3_PUBLIC_ENDPOINT sets the presigning endpoint only', () => {
    const c = loadConfig(
      envWith({
        S3_ENDPOINT: 'http://s3:8333',
        S3_PUBLIC_ENDPOINT: 'http://s3.ota.localhost:8080',
      }),
    );
    expect(c.s3.endpoint).toBe('http://s3:8333');
    expect(c.s3.publicEndpoint).toBe('http://s3.ota.localhost:8080');
  });

  test('S3_FORCE_PATH_STYLE=false turns path style off', () => {
    expect(loadConfig(envWith({ S3_FORCE_PATH_STYLE: 'false' })).s3.forcePathStyle).toBe(false);
  });

  test('refuses a missing S3_ENDPOINT with ConfigError naming it', () => {
    expect(configErrorOf(() => loadConfig(envWith({ S3_ENDPOINT: '' }))).message).toContain(
      'S3_ENDPOINT',
    );
  });

  test('deliveryUrl defaults to publicUrl', () => {
    const config = loadConfig(envWith({ OTA_PUBLIC_URL: 'https://api.example.com' }));
    expect(config.deliveryUrl).toBe('https://api.example.com');
    expect(loadConfig(envWith({ OTA_DELIVERY_URL: 'https://cdn.example.com' })).deliveryUrl).toBe(
      'https://cdn.example.com',
    );
  });
});

describe('patch worker switch', () => {
  test('PATCH_WORKER defaults to on; "off" turns it off; anything else is refused', () => {
    expect(loadConfig(envWith({})).patchWorker).toBe(true);
    expect(loadConfig(envWith({ PATCH_WORKER: 'off' })).patchWorker).toBe(false);
    expect(loadConfig(envWith({ PATCH_WORKER: 'on' })).patchWorker).toBe(true);
    expect(() => loadConfig(envWith({ PATCH_WORKER: 'maybe' }))).toThrow(/PATCH_WORKER/);
  });
});

describe('MAIL_FROM', () => {
  test('defaults to no-reply at the API host', () => {
    const c = loadConfig(
      envWith({ OTA_PUBLIC_URL: 'https://api.example.com', MAIL_FROM: undefined }),
    );
    expect(c.mailFrom).toBe('OTA <no-reply@api.example.com>');
  });

  test('is used as given (blank means the default)', () => {
    expect(loadConfig(envWith({ MAIL_FROM: 'OTA <no-reply@example.com>' })).mailFrom).toBe(
      'OTA <no-reply@example.com>',
    );
    expect(loadConfig(envWith({ MAIL_FROM: '  ' })).mailFrom).toMatch(/^OTA <no-reply@/);
  });

  test('without an @ is a ConfigError naming the variable', () => {
    expect(configErrorOf(() => loadConfig(envWith({ MAIL_FROM: 'OTA' }))).message).toContain(
      'MAIL_FROM',
    );
  });
});
