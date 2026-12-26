import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/global-setup.ts'],
    // Sign-up (argon2id) and real builds outlast the 5 s default.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
