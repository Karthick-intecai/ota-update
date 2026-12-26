import { readFileSync } from 'node:fs';
import { Command, CommanderError } from 'commander';
import { doctorCommand } from './commands/doctor.js';
import { CliError } from './core/errors.js';
import type { Io } from './core/io.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

/** Everything a command needs: where to write, the environment, and how to exit. */
export interface Ctx {
  io: Io;
  env: NodeJS.ProcessEnv;
}

/** Runs `ota <argv>`; returns the exit code. Commands throw `CliError` for user-facing failures. */
export async function run(argv: string[], env: NodeJS.ProcessEnv, io: Io): Promise<number> {
  const ctx: Ctx = { io, env };
  let code = 0;
  const program = new Command()
    .name('ota')
    .description('OTA platform command-line tool')
    .version(pkg.version)
    .exitOverride()
    .configureOutput({
      writeOut: (s) => io.out(s.replace(/\n$/, '')),
      writeErr: (s) => io.err(s.replace(/\n$/, '')),
    });

  /** Registers a command whose action returns an exit code (or nothing for 0). */
  const action =
    <A extends unknown[]>(fn: (ctx: Ctx, ...args: A) => Promise<number | void>) =>
    async (...args: A) => {
      code = (await fn(ctx, ...args)) ?? 0;
    };

  program
    .command('doctor')
    .description('Check your machine (and this project, if it has ota.json)')
    .action(action(async (c) => doctorCommand(c.io, c.env)));

  for (const register of registrations) register(program, action);

  try {
    await program.parseAsync(argv, { from: 'user' });
  } catch (err) {
    if (err instanceof CommanderError) return err.exitCode === 0 ? 0 : 1;
    if (err instanceof CliError) {
      io.err(`error: ${err.message}`);
      return 1;
    }
    throw err;
  }
  return code;
}

type Action = <A extends unknown[]>(
  fn: (ctx: Ctx, ...args: A) => Promise<number | void>,
) => (...args: A) => Promise<void>;

/** Command modules add themselves here (see commands/index.ts). */
export const registrations: ((program: Command, action: Action) => void)[] = [];

await import('./commands/index.js');
