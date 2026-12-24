import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ADAPTER_API_VERSION, type FrameworkAdapter } from '@ota/poc-adapter-api';

/**
 * Loads an adapter plug-in by path ('.' or '/' prefix, relative to baseDir) or by package name
 * (resolved from the project, like any project dependency). The core never names an adapter.
 */
export async function loadAdapter(spec: string, baseDir: string, projectDir: string): Promise<FrameworkAdapter> {
  let file: string;
  if (spec.startsWith('.') || spec.startsWith('/')) {
    file = path.resolve(baseDir, spec);
    if (!existsSync(file)) throw new Error(`adapter not found: ${spec}`);
  } else {
    try {
      file = createRequire(path.join(projectDir, 'package.json')).resolve(spec);
    } catch (err) {
      throw new Error(`adapter not found: ${spec}`, { cause: err });
    }
  }
  const mod = (await import(pathToFileURL(file).href)) as { default?: FrameworkAdapter };
  const adapter = mod.default;
  if (!adapter?.descriptor || typeof adapter.build !== 'function' || typeof adapter.resolveRuntimeId !== 'function') {
    throw new Error(`adapter ${spec} has no default export implementing FrameworkAdapter`);
  }
  const { id, apiVersion } = adapter.descriptor;
  if (apiVersion !== ADAPTER_API_VERSION) {
    throw new Error(`adapter ${id} uses api v${apiVersion}, this CLI supports v${ADAPTER_API_VERSION}`);
  }
  return adapter;
}
