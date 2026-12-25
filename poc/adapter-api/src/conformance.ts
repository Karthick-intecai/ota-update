import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { checkArtifactSet } from './rules.ts';
import { ADAPTER_API_VERSION, type AdapterContext, type ArtifactSet, type FrameworkAdapter, type Platform } from './types.ts';

/** Runs an adapter's build and checks everything the contract promises. Throws listing every problem. */
export async function assertConformant(
  adapter: FrameworkAdapter,
  ctx: AdapterContext,
  platform: Platform,
): Promise<ArtifactSet> {
  const { id, apiVersion } = adapter.descriptor;
  if (apiVersion !== ADAPTER_API_VERSION) {
    throw new Error(`adapter ${id} uses api v${apiVersion}, expected v${ADAPTER_API_VERSION}`);
  }
  const set = await adapter.build(ctx, platform);
  const errs = checkArtifactSet(set);
  if (set.platform !== platform) errs.push(`platform: built ${set.platform}, asked for ${platform}`);
  const rt = await adapter.resolveRuntimeId(ctx, platform);
  if (set.runtimeId !== rt) errs.push(`runtimeId: set has ${set.runtimeId}, resolveRuntimeId gives ${rt}`);
  for (const f of set.files) {
    const bytes = await readFile(f.localPath);
    const sha = createHash('sha256').update(bytes).digest('hex');
    if (sha !== f.sha256) errs.push(`${f.path}: sha256 mismatch`);
    if (bytes.length !== f.size) errs.push(`${f.path}: size mismatch`);
  }
  if (errs.length) throw new Error(`adapter ${id} is not conformant:\n- ${errs.join('\n- ')}`);
  return set;
}
