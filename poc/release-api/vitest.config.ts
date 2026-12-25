import { defineConfig } from 'vitest/config';
// Tests share one Postgres + SeaweedFS; each test uses its own app id, so files may run in parallel.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], testTimeout: 20_000 } });
