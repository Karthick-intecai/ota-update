import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Config {
  port: number;
  databaseUrl: string;
  s3: { endpoint: string; accessKeyId: string; secretAccessKey: string; bucket: string };
  adminToken: string;
  /** Base URL devices use to reach this server (asset URLs in Expo manifests). */
  publicBaseUrl: string;
  expoPrivateKeyPem?: string;
  nativePrivateKeyPem?: string;
}

const S3_CONFIG = fileURLToPath(new URL('../../../infra/s3-config.json', import.meta.url));

/** The local SeaweedFS secret for the access key, from the committed local-only infra config. */
function localS3Secret(accessKey: string): string {
  const cfg = JSON.parse(readFileSync(S3_CONFIG, 'utf8')) as {
    identities: { credentials: { accessKey: string; secretKey: string }[] }[];
  };
  const cred = cfg.identities.flatMap((i) => i.credentials).find((c) => c.accessKey === accessKey);
  if (!cred) throw new Error(`no secret for S3 access key ${accessKey} in ${S3_CONFIG}`);
  return cred.secretKey;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const accessKeyId = env.OTA_S3_ACCESS_KEY ?? 'otaadmin';
  return {
    port: Number(env.OTA_PORT ?? 4300),
    databaseUrl: env.OTA_DATABASE_URL ?? `postgres://ota:ota@127.0.0.1:${env.OTA_PG_PORT ?? 5432}/ota`,
    s3: {
      endpoint: env.OTA_S3_ENDPOINT ?? `http://127.0.0.1:${env.OTA_S3_PORT ?? 8333}`,
      accessKeyId,
      secretAccessKey: env.OTA_S3_SECRET_KEY ?? localS3Secret(accessKeyId),
      bucket: env.OTA_S3_BUCKET ?? 'ota-artifacts',
    },
    adminToken: env.OTA_ADMIN_TOKEN ?? 'dev-token',
    publicBaseUrl: (env.OTA_PUBLIC_BASE_URL ?? 'http://10.0.2.2:4300').replace(/\/+$/, ''),
  };
}
