import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

/** Where a command writes and reads: real terminal in `ota`, captured in tests. */
export interface Io {
  cwd: string;
  /** Data (stdout). */
  out(line: string): void;
  /** Progress, warnings and errors (stderr). */
  err(line: string): void;
  openBrowser(url: string): Promise<void>;
  prompt?(question: string, choices?: string[]): Promise<string>;
  /** Like prompt, without echoing what is typed (passphrases). */
  secret?(question: string): Promise<string>;
}

export const realIo: Io = {
  cwd: process.cwd(),
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  openBrowser: async (url) => {
    const cmd =
      process.platform === 'darwin'
        ? 'open'
        : process.platform === 'win32'
          ? 'explorer'
          : 'xdg-open';
    try {
      spawn(cmd, [url], { stdio: 'ignore', detached: true })
        .on('error', () => {})
        .unref();
    } catch {
      // Best effort: the URL is printed anyway.
    }
  },
  prompt: process.stdin.isTTY
    ? async (question, choices) => {
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        try {
          const hint = choices?.length ? ` (${choices.join(', ')})` : '';
          return (await rl.question(`${question}${hint}: `)).trim();
        } finally {
          rl.close();
        }
      }
    : undefined,
  secret: process.stdin.isTTY
    ? async (question) => {
        process.stderr.write(`${question}: `);
        // Echo goes nowhere: the typed passphrase never reaches the terminal.
        const muted = new Writable({ write: (_chunk, _enc, done) => done() });
        const rl = createInterface({ input: process.stdin, output: muted, terminal: true });
        try {
          return (await rl.question('')).trim();
        } finally {
          rl.close();
          process.stderr.write('\n');
        }
      }
    : undefined,
};
