import { fileURLToPath } from 'node:url';
import { describeFile, type FrameworkAdapter } from '@ota/poc-adapter-api';

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));

/**
 * Test adapter. options.mode: 'ok' (default) | 'twoLaunch'. options.runtimeId overrides 'fake-1'.
 * options.extraFile adds that file as an asset (unique bytes, to check what got uploaded).
 */
const adapter: FrameworkAdapter = {
  descriptor: { id: 'fake', apiVersion: 1 },
  resolveRuntimeId: async (ctx) => (ctx.options.runtimeId as string | undefined) ?? 'fake-1',
  build: async (ctx, platform) => {
    const launch = await describeFile(here('./fake.bundle'), 'main.bundle', 'launch');
    const asset = await describeFile(here('./logo.png'), 'assets/logo.png', 'asset');
    if (ctx.options.mode === 'twoLaunch') asset.role = 'launch';
    const extra = typeof ctx.options.extraFile === 'string'
      ? [await describeFile(ctx.options.extraFile, 'assets/extra.bin', 'asset')]
      : [];
    return {
      platform,
      runtimeId: await adapter.resolveRuntimeId(ctx, platform),
      files: [launch, asset, ...extra],
      metadata: { from: 'fake' },
    };
  },
};
export default adapter;
