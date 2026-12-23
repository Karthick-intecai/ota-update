import { randomUUID } from 'node:crypto';
import { access, copyFile, cp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface PublishOptions {
  /** Output directory of `npx expo export`. */
  exportDir: string;
  /** Output of `npx expo config --json --type public`. */
  expoConfigPath: string;
  updatesDir: string;
  runtimeVersion: string;
  now?: Date;
}

/** Copies an `expo export` output into the update store as a new update. */
export async function publishUpdate(opts: PublishOptions): Promise<{ id: string; dir: string }> {
  try {
    await access(path.join(opts.exportDir, 'metadata.json'));
  } catch {
    throw new Error(
      `${opts.exportDir} has no metadata.json; is it an \`expo export\` output directory?`,
    );
  }
  const id = randomUUID();
  const dir = path.resolve(opts.updatesDir, opts.runtimeVersion, id);
  await mkdir(path.dirname(dir), { recursive: true });
  await cp(opts.exportDir, dir, { recursive: true });
  await copyFile(opts.expoConfigPath, path.join(dir, 'expoConfig.json'));
  const createdAt = (opts.now ?? new Date()).toISOString();
  await writeFile(path.join(dir, 'update.json'), `${JSON.stringify({ id, createdAt }, null, 2)}\n`);
  return { id, dir };
}

// CLI: node src/publish.ts <exportDir> <expoConfigPath> <updatesDir> <runtimeVersion>
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [exportDir, expoConfigPath, updatesDir, runtimeVersion] = process.argv.slice(2);
  if (!exportDir || !expoConfigPath || !updatesDir || !runtimeVersion) {
    console.error(
      'usage: node src/publish.ts <exportDir> <expoConfigPath> <updatesDir> <runtimeVersion>',
    );
    process.exit(2);
  }
  const { id } = await publishUpdate({ exportDir, expoConfigPath, updatesDir, runtimeVersion });
  console.log(id);
}
