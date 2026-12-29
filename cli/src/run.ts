import { readFileSync } from 'node:fs';
import { Command, CommanderError } from 'commander';
import { doctorCommand } from './commands/doctor.js';
import { CliError } from './core/errors.js';
import type { Action, Ctx } from './core/context.js';
import type { Io } from './core/io.js';
import { commands } from './commands/index.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export type { Ctx } from './core/context.js';

/** Runs `ota <argv>`; returns the exit code. Commands throw `CliError` for user-facing failures. */
export async function run(argv: string[], env: NodeJS.ProcessEnv, io: Io): Promise<number> {
  const ctx: Ctx = { io, env };
  let code = 0;
  const program = new Command()
    .name('ota')
    .description('OTA platform command-line tool')
    .version(pkg.version, '-v, --version')
    .exitOverride()
    .configureOutput({
      writeOut: (s) => io.out(s.replace(/\n$/, '')),
      writeErr: (s) => io.err(s.replace(/\n$/, '')),
    });

  /** Registers a command whose action returns an exit code (or nothing for 0). */
  const action: Action =
    (fn) =>
    async (...args) => {
      code = (await fn(ctx, ...args)) ?? 0;
    };

  program
    .command('doctor')
    .description('Check your machine (and this project, if it has ota.json)')
    .action(action(async (c) => doctorCommand(c.io, c.env)));

  for (const register of commands) register(program, action);

  try {
    // `-V` (the old flag) still prints the version.
    await program.parseAsync(argv.length === 1 && argv[0] === '-V' ? ['-v'] : argv, {
      from: 'user',
    });
  } catch (err) {
    if (err instanceof CommanderError) return err.exitCode === 0 ? 0 : 1;
    if (err instanceof CliError) {
      io.err(`error: ${err.message}`);
      return 1;
    }
    // Anything else is a bug or an unexpected environment: one line, the stack only on request.
    io.err(`error: ${err instanceof Error ? err.message : String(err)}`);
    if (env.OTA_DEBUG && err instanceof Error && err.stack) io.err(err.stack);
    else io.err('(set OTA_DEBUG=1 for details)');
    return 1;
  }
  return code;
}
