import Fastify, { type FastifyInstance } from 'fastify';
import { registerAdmin } from './admin.ts';
import type { Deps } from './deps.ts';
import { registerExpo } from './facade-expo.ts';
import { registerNative } from './facade-native.ts';

export type { Deps } from './deps.ts';

export function buildApp(deps: Deps): FastifyInstance {
  const app = Fastify({ logger: process.env.OTA_LOG === '1' });
  registerAdmin(app, deps);
  registerNative(app, deps);
  registerExpo(app, deps);
  return app;
}
