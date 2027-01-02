import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

// What a customer gets from the packed tarball: the engine must travel inside it.
const pkgDir = join(__dirname, '..');
let files: string[] = [];

beforeAll(() => {
  execFileSync('node', ['scripts/vendor-engine.mjs'], { cwd: pkgDir });
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: pkgDir, encoding: 'utf8' });
  files = (JSON.parse(out) as Array<{ files: Array<{ path: string }> }>)[0]!.files.map((f) => f.path);
}, 120_000);

describe('packed @ota/react-native', () => {
  it('carries the iOS engine sources', () => {
    expect(files.filter((f) => /^ios\/Engine\/.+\.swift$/.test(f)).length).toBeGreaterThan(5);
    expect(files).toContain('ios/Engine/OTAEngine.swift');
  });

  it('carries the Android engine sources', () => {
    expect(files.filter((f) => /^android\/engine\/.+\.kt$/.test(f)).length).toBeGreaterThan(5);
  });

  it('carries no build output', () => {
    expect(files.filter((f) => /(^|\/)(build|\.build|node_modules)\//.test(f))).toEqual([]);
  });

  it('copies the engine from the OtaUpdateEngine package', () => {
    expect(readFileSync(join(pkgDir, 'scripts/vendor-engine.mjs'), 'utf8')).toMatch(/'\.\.\/ios\/Sources\/OtaUpdateEngine'/);
  });

  it('asks CocoaPods for no OTASDK pod', () => {
    expect(readFileSync(join(pkgDir, 'OtaReactNative.podspec'), 'utf8')).not.toMatch(/OTASDK/);
    expect(readFileSync(join(pkgDir, 'ios/OtaBridge.swift'), 'utf8')).not.toMatch(/import OTASDK/);
  });
});
