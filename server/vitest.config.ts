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
  },
});
