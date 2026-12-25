import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC emits the decorator metadata NestJS dependency injection needs (esbuild does not).
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    // Roles, the test database and its migrations, once per run.
    globalSetup: ['./test/global-setup.ts'],
    // Test files share one database and resetDb() truncates it, so they run one at a time.
    fileParallelism: false,
    // Each file gets a fresh worker: files install a global undici dispatcher (the fake OAuth
    // providers) and module-level state that must not leak into the next file. Chosen on
    // purpose, which also turns off vitest's "faster with isolate: false" hint.
    isolate: true,
    // argon2id sign-up, sign-in and 2FA flows outlast the 5 s default on a busy machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
