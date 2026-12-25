import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { describeFile, type AdapterContext, type FrameworkAdapter, type Platform } from '@ota/poc-adapter-api';

async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(path.join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(dir, rel)));
    else out.push(rel);
  }
  return out.sort();
}

function runtimeOf(ctx: AdapterContext): string {
  const rt = ctx.options.runtimeId;
  if (typeof rt !== 'string' || rt.length === 0) throw new Error('adapter-web needs options.runtimeId');
  return rt;
}

/**
 * Toy web-content adapter (the Capacitor model: web files shipped inside a native app).
 * A site folder → index.html is the launch file, every other file an asset.
 * Added after the CLI core and backend existed, to show neither needs a change for a new framework.
 */
const adapter: FrameworkAdapter = {
  descriptor: { id: 'web', apiVersion: 1 },

  async resolveRuntimeId(ctx) {
    return runtimeOf(ctx);
  },

  async build(ctx, platform: Platform) {
    const site = path.resolve(ctx.projectDir, (ctx.options.siteDir as string | undefined) ?? '.');
    const all = await listFiles(site);
    if (!all.includes('index.html')) throw new Error(`${site} has no index.html`);
    const files = [await describeFile(path.join(site, 'index.html'), 'index.html', 'launch')];
    for (const rel of all.filter((f) => f !== 'index.html')) files.push(await describeFile(path.join(site, rel), rel, 'asset'));
    return { platform, runtimeId: runtimeOf(ctx), files, metadata: {} };
  },
};

export default adapter;
