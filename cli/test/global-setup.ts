import type { TestProject } from 'vitest/node';
import { startServer } from './helpers/server.js';

declare module 'vitest' {
  export interface ProvidedContext {
    serverUrl: string;
    databaseUrl: string;
  }
}

/** One real server for the whole run (each start recreates its database, ota_cli_test). */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const server = await startServer();
  project.provide('serverUrl', server.url);
  project.provide('databaseUrl', server.databaseUrl);
  return () => server.close();
}
