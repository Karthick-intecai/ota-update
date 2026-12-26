import type { Io } from '../core/io.js';
import { doctorExitCode, runChecks } from '../doctor/checks.js';
import { dirExists, execReal, formatResults } from '../doctor/run.js';

export async function doctorCommand(io: Io, env: NodeJS.ProcessEnv): Promise<number> {
  const results = await runChecks(execReal, env, {
    nodeVersion: process.version,
    platform: process.platform,
    dirExists,
  });
  io.out(formatResults(results));
  return doctorExitCode(results);
}
