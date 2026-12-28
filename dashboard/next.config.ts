import { join } from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Production image (dashboard/Dockerfile): a self-contained server; tracing from the repo root
  // because dependencies live in the pnpm workspace's node_modules.
  output: 'standalone',
  outputFileTracingRoot: join(__dirname, '..'),
  // `next dev` would otherwise write dashboard/AGENTS.md (agent rules and upgrade nudges) on every
  // start. It is not part of the project; .gitignore also lists it.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
