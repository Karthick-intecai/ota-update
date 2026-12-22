#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { doctorCommand } from './commands/doctor.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

const program = new Command()
  .name('ota')
  .description('OTA platform command-line tool')
  .version(pkg.version);

program
  .command('doctor')
  .description('Check that your machine has the tools needed to develop with OTA')
  .action(doctorCommand);

await program.parseAsync();
