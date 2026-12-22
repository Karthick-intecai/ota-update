import { doctorExitCode, runChecks } from '../doctor/checks.js';
import { dirExists, execReal, formatResults } from '../doctor/run.js';

export async function doctorCommand(): Promise<void> {
  const results = await runChecks(execReal, process.env, {
    nodeVersion: process.version,
    platform: process.platform,
    dirExists,
  });
  console.log(formatResults(results));
  process.exitCode = doctorExitCode(results);
}
