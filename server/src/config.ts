import { isIP } from 'node:net';
import { Client } from 'pg';
import { z } from 'zod';

/** Thrown when the server must not start: bad environment or an unsafe database role. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

export interface Config {
  /** `ota_app`: the role the server runs as (no BYPASSRLS, owns nothing). */
  databaseUrl: string;
  /** `ota_owner`: owns the schema and runs migrations. */
  databaseOwnerUrl: string;
  secretKey: Buffer;
  publicUrl: string;
  dashboardUrl: string;
  smtpUrl: string;
  /** The From header of every email (`MAIL_FROM`; default `OTA <no-reply@<API host>>`). */
  mailFrom: string;
  google?: { clientId: string; clientSecret: string };
  github?: { clientId: string; clientSecret: string };
  secureCookies: boolean;
  /**
   * The reverse proxies in front of the server whose `X-Forwarded-For` is believed
   * (`OTA_TRUST_PROXY`: comma-separated IPs or CIDRs, or `loopback`, `linklocal`, `uniquelocal`;
   * default none). The client IP is then the nearest address not on this list; the sign-in and
   * device-code rate limits key on it. With none, the socket address is used and
   * `X-Forwarded-For` is ignored, so behind a proxy every client would share the proxy's IP (and
   * one IP lockout). Fastify 5.12 ignores a hop count, so proxies are named by address.
   */
  trustProxy: string[];
  /** S3-compatible object storage for release files (SeaweedFS locally; R2 or S3 later). */
  s3: {
    endpoint: string;
    /** Endpoint presigned upload links are signed for (`S3_PUBLIC_ENDPOINT`, default `endpoint`). */
    publicEndpoint: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    region: string;
    forcePathStyle: boolean;
  };
  /** Base URL devices download release files from (`OTA_DELIVERY_URL`, default `publicUrl`). */
  deliveryUrl: string;
  /**
   * The key safe for managed signing (`OTA_KEY_SAFE_URL`, `OTA_KEY_SAFE_TOKEN`); null when no token
   * is set, and then apps are created without a managed key.
   */
  keySafe: { url: string; token: string } | null;
  /** Run the patch worker in this process (`PATCH_WORKER`, `on` by default, `off` to skip). */
  patchWorker: boolean;
  /**
   * Crash and error event storage (Phase 3.1 §12): `CLICKHOUSE_URL`, `CLICKHOUSE_USER`,
   * `CLICKHOUSE_PASSWORD`, `CLICKHOUSE_DATABASE`. Only `EventStore` talks to it.
   */
  clickhouse: { url: string; user: string; password: string; database: string };
}

const MIN_SECRET_KEY_BYTES = 32;
const HEX = /^(?:[0-9a-fA-F]{2})+$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Hex wins over base64 when a value is valid as both, so a 64-char hex key is 32 bytes. */
function decodeSecretKey(value: string): Buffer | undefined {
  if (HEX.test(value)) return Buffer.from(value, 'hex');
  if (BASE64.test(value)) return Buffer.from(value, 'base64');
  return undefined;
}

/** Unset and empty (`KEY=` in an .env file) both mean "not configured". */
const blankToUndefined = (v: unknown) => (v === '' ? undefined : v);
const optional = z.preprocess(blankToUndefined, z.string().optional());
const required = z.preprocess(blankToUndefined, z.string({ error: 'is required' }));
const url = (fallback: string) =>
  z.preprocess(blankToUndefined, z.url({ error: 'must be a URL' }).default(fallback));

/** `@fastify/proxy-addr`'s names for address ranges. */
const PROXY_RANGE_NAMES = new Set(['loopback', 'linklocal', 'uniquelocal']);

function isProxyAddress(entry: string): boolean {
  if (PROXY_RANGE_NAMES.has(entry)) return true;
  const [address = '', prefix, ...rest] = entry.split('/');
  const version = isIP(address);
  if (version === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= (version === 4 ? 32 : 128);
}

const trustProxy = z.preprocess(
  blankToUndefined,
  z
    .string()
    .transform((value) => value.split(',').map((entry) => entry.trim()))
    .refine((entries) => entries.every(isProxyAddress), {
      error: 'must list proxy IPs or CIDRs (or loopback, linklocal, uniquelocal), comma-separated',
    })
    .default([]),
);

const secretKey = required.transform((value, ctx) => {
  const key = decodeSecretKey(value.trim());
  if (!key || key.length < MIN_SECRET_KEY_BYTES) {
    // Never echo the value: it is a secret.
    ctx.addIssue({
      code: 'custom',
      message: `must be at least ${MIN_SECRET_KEY_BYTES} bytes, base64 or hex (generate one: openssl rand -base64 32)`,
    });
    return z.NEVER;
  }
  return key;
});

const schema = z.object({
  DATABASE_URL: required,
  DATABASE_OWNER_URL: required,
  OTA_SECRET_KEY: secretKey,
  OTA_PUBLIC_URL: url('http://localhost:4000'),
  OTA_DASHBOARD_URL: url('http://localhost:3000'),
  SMTP_URL: url('smtp://localhost:1025'),
  MAIL_FROM: z.preprocess(
    (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z
      .string()
      .regex(/@/, { error: 'must be an email address, e.g. OTA <no-reply@example.com>' })
      .optional(),
  ),
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  GITHUB_CLIENT_ID: optional,
  GITHUB_CLIENT_SECRET: optional,
  OTA_TRUST_PROXY: trustProxy,
  OTA_DELIVERY_URL: z.preprocess(blankToUndefined, z.url({ error: 'must be a URL' }).optional()),
  PATCH_WORKER: z.enum(['on', 'off'], { error: 'must be on or off' }).default('on'),
  OTA_KEY_SAFE_URL: url('http://127.0.0.1:8200'),
  OTA_KEY_SAFE_TOKEN: optional,
  CLICKHOUSE_URL: url('http://127.0.0.1:8123'),
  CLICKHOUSE_USER: z.preprocess(blankToUndefined, z.string().default('ota')),
  CLICKHOUSE_PASSWORD: z.preprocess(blankToUndefined, z.string().default('')),
  CLICKHOUSE_DATABASE: z.preprocess(
    blankToUndefined,
    z
      .string()
      .regex(/^[a-z_][a-z0-9_]*$/, { error: 'must be a plain name (a-z, 0-9, _)' })
      .default('ota'),
  ),
  S3_ENDPOINT: z.preprocess(blankToUndefined, z.url({ error: 'must be a URL' })),
  S3_PUBLIC_ENDPOINT: z.preprocess(blankToUndefined, z.url({ error: 'must be a URL' }).optional()),
  S3_BUCKET: required,
  S3_ACCESS_KEY_ID: required,
  S3_SECRET_ACCESS_KEY: required,
  S3_REGION: z.preprocess(blankToUndefined, z.string().default('us-east-1')),
  S3_FORCE_PATH_STYLE: z.preprocess(
    blankToUndefined,
    z.enum(['true', 'false'], { error: 'must be true or false' }).default('true'),
  ),
});

function provider(clientId?: string, clientSecret?: string) {
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

/** Reads and validates the server configuration (spec §5.10). Throws `ConfigError`. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`);
    throw new ConfigError(`Invalid configuration: ${problems.join('; ')}`);
  }
  const e = parsed.data;
  const publicUrl = new URL(e.OTA_PUBLIC_URL);
  return {
    databaseUrl: e.DATABASE_URL,
    databaseOwnerUrl: e.DATABASE_OWNER_URL,
    secretKey: e.OTA_SECRET_KEY,
    publicUrl: e.OTA_PUBLIC_URL,
    dashboardUrl: e.OTA_DASHBOARD_URL,
    smtpUrl: e.SMTP_URL,
    mailFrom: e.MAIL_FROM ?? `OTA <no-reply@${publicUrl.hostname}>`,
    google: provider(e.GOOGLE_CLIENT_ID, e.GOOGLE_CLIENT_SECRET),
    github: provider(e.GITHUB_CLIENT_ID, e.GITHUB_CLIENT_SECRET),
    // Secure cookies need https; a plain-http stack (local dev, the local production stack on
    // *.ota.localhost) would otherwise set cookies the browser drops.
    secureCookies: publicUrl.protocol === 'https:',
    trustProxy: e.OTA_TRUST_PROXY,
    s3: {
      endpoint: e.S3_ENDPOINT,
      publicEndpoint: e.S3_PUBLIC_ENDPOINT ?? e.S3_ENDPOINT,
      bucket: e.S3_BUCKET,
      accessKeyId: e.S3_ACCESS_KEY_ID,
      secretAccessKey: e.S3_SECRET_ACCESS_KEY,
      region: e.S3_REGION,
      forcePathStyle: e.S3_FORCE_PATH_STYLE === 'true',
    },
    deliveryUrl: e.OTA_DELIVERY_URL ?? e.OTA_PUBLIC_URL,
    patchWorker: e.PATCH_WORKER === 'on',
    keySafe: e.OTA_KEY_SAFE_TOKEN ? { url: e.OTA_KEY_SAFE_URL, token: e.OTA_KEY_SAFE_TOKEN } : null,
    clickhouse: {
      url: e.CLICKHOUSE_URL,
      user: e.CLICKHOUSE_USER,
      password: e.CLICKHOUSE_PASSWORD,
      database: e.CLICKHOUSE_DATABASE,
    },
  };
}

/**
 * Refuses a database role that could defeat row-level security: a superuser, a role with
 * BYPASSRLS, one that owns a table in schema `public` (owners skip non-forced RLS and can
 * change policies), or a member of a role that owns one (it inherits the owner's rights and the
 * policies written for the owner, which the SECURITY DEFINER functions rely on). Called once at
 * startup with `DATABASE_URL`.
 */
export async function assertAppRoleIsSafe(databaseUrl: string): Promise<void> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      owned_tables: number;
      member_of_owners: string[];
    }>(
      `select r.rolname, r.rolsuper, r.rolbypassrls,
              (select count(*)::int
                 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relowner = r.oid
              ) as owned_tables,
              array(select distinct pg_get_userbyid(c.relowner)::text
                      from pg_class c join pg_namespace n on n.oid = c.relnamespace
                     where n.nspname = 'public' and c.relkind in ('r', 'p')
                       and c.relowner <> r.oid and pg_has_role(r.oid, c.relowner, 'MEMBER')
                     order by 1
              ) as member_of_owners
         from pg_roles r where r.rolname = current_user`,
    );
    const role = rows[0];
    if (!role) throw new ConfigError('Could not read the database role of DATABASE_URL');
    const problems = [
      role.rolsuper && 'is a superuser',
      role.rolbypassrls && 'has BYPASSRLS',
      role.owned_tables > 0 && `owns ${role.owned_tables} table(s) in schema public`,
      // A member inherits the owner's privileges and any policy written for the owner role.
      !role.rolsuper &&
        role.member_of_owners.length > 0 &&
        `is a member of ${role.member_of_owners.join(', ')}, which owns tables in schema public`,
    ].filter(Boolean);
    if (problems.length > 0) {
      throw new ConfigError(
        `Unsafe database role "${role.rolname}": it ${problems.join(', ')}. ` +
          'The server must connect as ota_app (see pnpm --filter @ota/server db:setup).',
      );
    }
  } finally {
    await client.end();
  }
}
