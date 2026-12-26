import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Io } from '../../src/core/io.js';
import { run } from '../../src/run.js';

export interface CliResult {
  code: number;
  out: string;
  err: string;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Answers for io.prompt, in order. */
  answers?: string[];
  opened?: string[];
  /** Called (and awaited) when the CLI opens a browser URL. */
  onOpen?: (url: string) => Promise<void>;
  /** Called with each stderr line as it is written (e.g. to approve a login mid-run). */
  onErr?: (line: string) => void;
}

/** A fresh folder for credentials ($XDG_CONFIG_HOME) per test. */
export const configHome = () => mkdtempSync(path.join(tmpdir(), 'ota-cli-config-'));

/** Runs `ota <argv>` in-process with captured output. */
export async function ota(argv: string[], o: RunOptions = {}): Promise<CliResult> {
  const out: string[] = [];
  const err: string[] = [];
  const answers = [...(o.answers ?? [])];
  const io: Io = {
    cwd: o.cwd ?? process.cwd(),
    out: (l) => out.push(l),
    err: (l) => {
      err.push(l);
      o.onErr?.(l);
    },
    openBrowser: async (u) => {
      o.opened?.push(u);
      await o.onOpen?.(u);
    },
    prompt: async (q) => {
      const a = answers.shift();
      if (a === undefined) throw new Error(`unexpected prompt: ${q}`);
      return a;
    },
  };
  const code = await run(argv, { XDG_CONFIG_HOME: configHome(), ...o.env }, io);
  return { code, out: out.join('\n'), err: err.join('\n') };
}
