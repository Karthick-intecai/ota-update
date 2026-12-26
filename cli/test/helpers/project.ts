import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Framework, OtaConfig, Platform } from '../../src/core/config.js';
import { configHome } from './cli.js';
import type { TestServer } from './server.js';

const FIX = fileURLToPath(new URL('../fixtures/', import.meta.url));

export interface TestProject {
  dir: string;
  /** Env for `ota`: its own credentials folder, logged in as the owner via OTA_TOKEN. */
  env: NodeJS.ProcessEnv;
  token: string;
  cookie: string;
  org: string;
  project: string;
  app: string;
  appId: string;
  config: OtaConfig;
}

const slug = (p: string) => `${p}-${randomBytes(4).toString('hex')}`;

/** A user, an org, a project and (unless `app: false`) an app, plus a copy of a fixture app folder. */
export async function makeProject(
  server: TestServer,
  framework: Framework,
  opts: { platforms?: Platform[]; app?: boolean; writeConfig?: boolean } = {},
): Promise<TestProject> {
  const platforms = opts.platforms ?? ['android'];
  const { cookie } = await server.user();
  const token = await server.token(cookie);
  const org = slug('org');
  const project = slug('prj');
  const app = slug('app');
  await server.call('POST', '/v1/orgs', { token }, { name: org, slug: org });
  await server.call(
    'POST',
    `/v1/orgs/${org}/projects`,
    { token },
    { name: project, slug: project },
  );
  let appId = '';
  if (opts.app !== false) {
    const created = await server.call<{ id: string }>(
      'POST',
      `/v1/orgs/${org}/projects/${project}/apps`,
      { token },
      { name: app, slug: app, framework, platforms },
    );
    appId = created.id;
  }
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'ota-cli-proj-')), 'app');
  cpSync(path.join(FIX, framework === 'expo' ? 'expo-app' : 'rn-app'), dir, { recursive: true });
  const config: OtaConfig = {
    server: server.url,
    org,
    project,
    app,
    framework,
    platforms,
    signing: {
      keyId: 'main',
      privateKey: 'keys/ota-main-private.pem',
      ...(framework === 'expo' && { certificate: 'keys/ota-main-certificate.pem' }),
    },
  };
  if (opts.writeConfig !== false)
    writeFileSync(path.join(dir, 'ota.json'), JSON.stringify(config, null, 2));
  const env: NodeJS.ProcessEnv = {
    XDG_CONFIG_HOME: configHome(),
    OTA_TOKEN: token,
    ...(framework === 'expo' && { OTA_EXPO_CONFIG_FILE: path.join(dir, 'expo-config.json') }),
  };
  return { dir, env, token, cookie, org, project, app, appId, config };
}
