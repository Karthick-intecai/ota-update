import type { TestProject } from 'vitest/node';
import { startServer } from './helpers/server.js';

declare module 'vitest' {
  export interface ProvidedContext {
    serverUrl: string;
    databaseUrl: string;
    managedServerUrl: string;
    managedDatabaseUrl: string;
  }
}

/**
 * Two real servers for the whole run (each start recreates its database): ota_cli_test without a
 * key safe, and ota_cli_managed_test with one. Started one after the other: both set up roles.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const server = await startServer();
  const managed = await startServer({ managed: true });
  project.provide('serverUrl', server.url);
  project.provide('databaseUrl', server.databaseUrl);
  project.provide('managedServerUrl', managed.url);
  project.provide('managedDatabaseUrl', managed.databaseUrl);
  return async () => {
    await Promise.all([server.close(), managed.close()]);
  };
}
