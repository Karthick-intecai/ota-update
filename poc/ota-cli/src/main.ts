#!/usr/bin/env node
import { PLATFORMS, type Platform } from '@ota/poc-adapter-api';
import { Command, InvalidArgumentError } from 'commander';
import { loadConfig } from './config.ts';
import { release, rollback } from './release.ts';

const platform = (v: string): Platform => {
  if (!(PLATFORMS as readonly string[]).includes(v)) throw new InvalidArgumentError(`must be one of ${PLATFORMS.join('|')}`);
  return v as Platform;
};

const program = new Command('ota-poc').description('POC 4 release CLI (frameworks come from adapter plug-ins)');

program
  .command('release')
  .requiredOption('--config <file>', 'ota.config.json')
  .requiredOption('--platform <platform>', PLATFORMS.join('|'), platform)
  .action(async (o: { config: string; platform: Platform }) => {
    const r = await release(await loadConfig(o.config), o.platform);
    console.log(r.id);
  });

program
  .command('rollback')
  .requiredOption('--config <file>', 'ota.config.json')
  .requiredOption('--platform <platform>', PLATFORMS.join('|'), platform)
  .action(async (o: { config: string; platform: Platform }) => {
    console.log(await rollback(await loadConfig(o.config), o.platform));
  });

program.parseAsync().catch((err: unknown) => {
  console.error(`ota-poc: ${(err as Error).message}`);
  process.exit(1);
});
