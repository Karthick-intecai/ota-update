import { describe, expect, it, vi } from 'vitest';

// Expo Router evaluates every route file in Node (and on web), where React Native has no
// TurboModuleRegistry. Importing the package there must not throw, and everything is a no-op.
vi.mock('react-native', () => ({ TurboModuleRegistry: undefined }));

describe('importing outside a React Native app', () => {
  it('does not throw, and the API does nothing', async () => {
    const obs = await import('../src/index');
    expect(obs.testHooks.action()).toBeNull();
    expect(() => obs.captureException(new Error('x'))).not.toThrow();
    expect(() => obs.testHooks.crashNative()).not.toThrow();
  });
});
