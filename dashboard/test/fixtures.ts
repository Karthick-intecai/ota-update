/** Example API answers for the dashboard page tests (shapes from the server's views). */
export const APP = {
  id: 'app_qjz27sdewa5n',
  slug: 'rn-app',
  name: 'Shop app',
  framework: 'react-native',
  platforms: ['android', 'ios'],
  ingestKey: 'oik_0123456789abcdefghijklmnopqrstuv',
};

export const APP_URL = '/v1/orgs/acme/projects/shop/apps/rn-app';

export function release(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    platform: 'android',
    runtimeVersion: '1.0.0',
    protocol: 'native-v1',
    status: 'committed',
    sequence: 2,
    createdAt: '2026-12-26T10:00:00.000Z',
    committedAt: '2026-12-26T10:00:01.000Z',
    message: 'Fix cart total',
    metadata: null,
    keyId: 'main',
    files: [
      {
        path: 'index.android.bundle',
        role: 'launch',
        sha256: 'a3f19c'.padEnd(64, '0'),
        size: 1_500_000,
        contentType: 'application/javascript',
      },
    ],
    funnel: { offered: 4210, downloads: 4388, running: 3902, failed: 37 },
    ...over,
  };
}

export function deployment(over: Record<string, unknown> = {}) {
  return {
    environment: 'production',
    channel: 'default',
    platform: 'android',
    runtimeVersion: '1.0.0',
    currentReleaseId: '3bced268-0000-4000-8000-000000000000',
    previousReleaseId: null,
    rolloutPercent: 50,
    paused: false,
    rolledBackAt: null,
    updatedAt: '2026-12-26T10:00:00.000Z',
    ...over,
  };
}
