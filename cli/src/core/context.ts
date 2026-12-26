import path from 'node:path';
import type { Command } from 'commander';
import type { AdapterContext } from '../adapters/index.js';
import type { Platform } from './config.js';
import { CliError } from './errors.js';
import type { Io } from './io.js';

/** Everything a command needs: where to write, and the environment. */
export interface Ctx {
  io: Io;
  env: NodeJS.ProcessEnv;
}
/** Wraps a command action that returns an exit code (or nothing for 0). */
export type Action = <A extends unknown[]>(
  fn: (ctx: Ctx, ...args: A) => Promise<number | void>,
) => (...args: A) => Promise<void>;

/** A command module: adds its commands to the program. */
export type Register = (program: Command, action: Action) => void;

export function platformsFor(configured: Platform[], flag?: string): Platform[] {
  if (!flag) return configured;
  if (flag !== 'android' && flag !== 'ios')
    throw new CliError(`Unknown platform "${flag}" (use android or ios).`);
  if (!configured.includes(flag))
    throw new CliError(
      `This app has no ${flag} platform (ota.json platforms: ${configured.join(', ')}).`,
    );
  return [flag];
}

export function adapterContext(
  ctx: Ctx,
  s: { dir: string; config: AdapterContext['config'] },
  from?: string,
): AdapterContext {
  return {
    projectDir: s.dir,
    config: s.config,
    log: (m) => ctx.io.err(m),
    exportDir: from ? path.resolve(ctx.io.cwd, from) : undefined,
    expoConfigFile: ctx.env.OTA_EXPO_CONFIG_FILE
      ? path.resolve(ctx.io.cwd, ctx.env.OTA_EXPO_CONFIG_FILE)
      : undefined,
  };
}
