import { readFile } from 'node:fs/promises';
import { checkArtifactSet, toReleaseRequest, type AdapterContext, type Platform } from '@ota/poc-adapter-api';
import type { LoadedConfig } from './config.ts';
import { AdminClient } from './http.ts';
import { loadAdapter } from './load-adapter.ts';

interface Opts {
  log: (msg: string) => void;
}

function context(cfg: LoadedConfig, log: (m: string) => void): AdapterContext {
  return { projectDir: cfg.projectDir, options: cfg.options, log };
}

/** Build with the configured adapter, check the set, upload missing blobs, create the release. */
export async function release(
  cfg: LoadedConfig,
  platform: Platform,
  opts: Opts = { log: console.error },
): Promise<{ id: string; uploaded: number; skipped: number }> {
  const adapter = await loadAdapter(cfg.adapter, cfg.baseDir, cfg.projectDir);
  opts.log(`building ${platform} with adapter ${adapter.descriptor.id}`);
  const set = await adapter.build(context(cfg, opts.log), platform);
  const problems = checkArtifactSet(set);
  if (set.platform !== platform) problems.push(`adapter built ${set.platform}, asked for ${platform}`);
  if (problems.length) throw new Error(`adapter ${adapter.descriptor.id} returned an invalid set:\n- ${problems.join('\n- ')}`);

  const client = new AdminClient(cfg.server, cfg.token);
  let uploaded = 0;
  let skipped = 0;
  for (const f of set.files) {
    if (await client.hasBlob(f.sha256)) {
      skipped++;
      continue;
    }
    await client.putBlob(f.sha256, await readFile(f.localPath));
    uploaded++;
  }
  const id = await client.createRelease(cfg.app, toReleaseRequest(set, adapter.descriptor.id));
  opts.log(`release ${id}: ${set.files.length} files (${uploaded} uploaded, ${skipped} already on the server), runtime ${set.runtimeId}`);
  return { id, uploaded, skipped };
}

/** Roll the app back to its embedded bundle for the runtime the adapter reports. */
export async function rollback(cfg: LoadedConfig, platform: Platform, opts: Opts = { log: console.error }): Promise<string> {
  const adapter = await loadAdapter(cfg.adapter, cfg.baseDir, cfg.projectDir);
  const runtimeId = await adapter.resolveRuntimeId(context(cfg, opts.log), platform);
  const at = await new AdminClient(cfg.server, cfg.token).rollback(cfg.app, platform, runtimeId);
  opts.log(`rolled back ${cfg.app} ${platform} runtime ${runtimeId} at ${at}`);
  return at;
}
