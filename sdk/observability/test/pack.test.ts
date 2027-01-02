import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

// What a customer gets from the packed tarball.
const pkgDir = join(__dirname, '..');
let files: string[] = [];

/** `@objc public static func name(_ a: T, ...)` in the Swift bridge → Objective-C selector names. */
function swiftSelectors(swift: string): string[] {
  return [...swift.matchAll(/@objc public static func (\w+)\(([^)]*)\)/g)]
    .map(([, name, params]) => (params!.trim() === '' ? name! : `${name}:`))
    .sort();
}

/** `+ (...)name` / `+ (...)name:(...)` declared in the .mm's Swift Package Manager branch. */
function declaredSelectors(mm: string, className: string): string[] {
  const block = mm.match(new RegExp(`@interface ${className} : NSObject([\\s\\S]*?)@end`))?.[1] ?? '';
  return [...block.matchAll(/^\+ \([^)]*\)\s*(\w+)(:?)/gm)].map(([, name, colon]) => `${name}${colon}`).sort();
}

function manifestTargets(manifest: string): string[] {
  return [...manifest.matchAll(/\.target\(\s*name: "(\w+)"/g)].map((m) => m[1]!);
}

beforeAll(() => {
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: pkgDir, encoding: 'utf8' });
  files = (JSON.parse(out) as Array<{ files: Array<{ path: string }> }>)[0]!.files.map((f) => f.path);
}, 120_000);

describe('packed @ota/observability', () => {
  it('ships a Swift Package Manager manifest with a Swift and an Objective-C++ target', () => {
    expect(files).toContain('Package.swift');
    expect(files).toContain('react-native-spm-prefix.h');
    const manifest = readFileSync(join(pkgDir, 'Package.swift'), 'utf8');
    expect(manifestTargets(manifest)).toEqual(['OtaObservability', 'OtaObservabilityTurboModule']);
    expect(manifest).toMatch(/exact: "2\.6\.1"/);
  });

  it('declares every bridge method for Swift Package Manager builds', () => {
    const swift = readFileSync(join(pkgDir, 'ios/RN/ObservabilityBridge.swift'), 'utf8');
    const mm = readFileSync(join(pkgDir, 'ios/RN/ObservabilityModule.mm'), 'utf8');
    expect(swiftSelectors(swift).length).toBeGreaterThan(5);
    expect(declaredSelectors(mm, 'ObservabilityBridge')).toEqual(swiftSelectors(swift));
  });

  it('carries no build output or test-only files', () => {
    expect(files.filter((f) => /(^|\/)(build|\.build|node_modules|Tests)\//.test(f))).toEqual([]);
    expect(files).not.toContain('ios/Package.swift');
  });
});
