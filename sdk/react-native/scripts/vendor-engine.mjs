// Copies the OTA engine's native sources into this package, so the packed package carries them
// (npm pack skips symlinks). The copies are git-ignored; edit the engine in sdk/ios and sdk/android.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
export const IOS_ENGINE_SOURCES = '../ios/Sources/OtaUpdateEngine';
const copies = [
  [IOS_ENGINE_SOURCES, 'ios/Engine'],
  ['../android/ota-sdk/src/main/kotlin', 'android/engine'],
];

for (const [from, to] of copies) {
  const src = join(pkg, from);
  const dest = join(pkg, to);
  if (!existsSync(src)) {
    // Installed from a tarball: the copies were packed already.
    if (existsSync(dest)) continue;
    throw new Error(`engine sources not found at ${src}`);
  }
  rmSync(dest, { recursive: true, force: true }); // replace, never merge: no stale files
  cpSync(src, dest, { recursive: true });
}
