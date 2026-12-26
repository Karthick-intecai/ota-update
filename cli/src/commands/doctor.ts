import type { Io } from '../core/io.js';
import { doctorExitCode, runChecks } from '../doctor/checks.js';
import { projectChecks } from '../doctor/project.js';
import { dirExists, execReal, formatResults } from '../doctor/run.js';

export async function doctorCommand(io: Io, env: NodeJS.ProcessEnv): Promise<number> {
  const tools = await runChecks(execReal, env, {
    nodeVersion: process.version,
    platform: process.platform,
    dirExists,
  });
  const project = await projectChecks({ io, env });
  io.out(formatResults(tools));
  if (project.length) io.out(`\nProject\n${formatResults(project)}`);
  return doctorExitCode([...tools, ...project]);
}
