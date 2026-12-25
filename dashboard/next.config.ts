import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // `next dev` would otherwise write dashboard/AGENTS.md (agent rules and upgrade nudges) on every
  // start. It is not part of the project; .gitignore also lists it.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
