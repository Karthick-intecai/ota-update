import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { CheckResult, Exec } from './checks.js';

/** Real Exec: rejects with ENOENT when the binary is missing; resolves with the exit code otherwise. */
export const execReal: Exec = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 15_000 }, (err, stdout, stderr) => {
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return reject(err);
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

export const dirExists = (p: string) => existsSync(p);

const ICON: Record<CheckResult['status'], string> = { ok: '✓', warn: '!', missing: '✗', fail: '✗' };

export function formatResults(results: CheckResult[]): string {
  const width = Math.max(...results.map((r) => r.name.length));
  return results
    .map((r) => {
      const line = `${ICON[r.status]} ${r.name.padEnd(width)}  ${r.detail}`;
      return r.hint && r.status !== 'ok' ? `${line}\n  ${' '.repeat(width)}  → ${r.hint}` : line;
    })
    .join('\n');
}
