import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const inFlight = new Map<string, Promise<string>>();

/**
 * Returns the path of a bsdiff patch from `basePath` to `targetPath`, generating it
 * into `cacheFile` on first use. Generation writes a temp file then renames it, and
 * concurrent callers for the same cache file share one generation.
 */
export function getOrCreatePatch(
  basePath: string,
  targetPath: string,
  cacheFile: string,
): Promise<string> {
  const pending = inFlight.get(cacheFile);
  if (pending) return pending;
  const job = (async () => {
    try {
      await access(cacheFile);
      return cacheFile;
    } catch {
      // not cached yet
    }
    await mkdir(path.dirname(cacheFile), { recursive: true });
    const tmp = `${cacheFile}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await run('bsdiff', [basePath, targetPath, tmp]);
      await rename(tmp, cacheFile);
    } finally {
      await rm(tmp, { force: true });
    }
    return cacheFile;
  })().finally(() => inFlight.delete(cacheFile));
  inFlight.set(cacheFile, job);
  return job;
}
