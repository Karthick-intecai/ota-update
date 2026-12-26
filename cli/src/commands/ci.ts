import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Ctx, Register } from '../core/context.js';
import { CliError } from '../core/errors.js';
import { session } from '../core/session.js';
import { githubWorkflow, type PackageManager } from '../templates/github-workflow.js';

const WORKFLOW = '.github/workflows/ota-release.yml';
const ENVS = ['development', 'staging', 'production'];

export function ciTokenRequest(app: string, envs: string[], expiresInDays: number) {
  return {
    name: `GitHub Actions (${app})`,
    expiresInDays,
    scopes: envs.map((env) => ({ env, actions: ['read', 'publish'] })),
  };
}

/** The commit this CLI was built from (it runs from an ota-update checkout), else main. */
function cliRef(): string {
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'main';
  }
}

function gitRoot(dir: string): string | null {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function packageManager(dir: string): PackageManager {
  if (existsSync(path.join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(path.join(dir, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

interface CiOpts {
  env: string;
  expiresInDays: string;
  branch: string;
  cliRef?: string;
  force?: boolean;
}

async function ciGithub(ctx: Ctx, opts: CiOpts): Promise<void> {
  const s = await session(ctx);
  const envs = opts.env.split(',').map((e) => e.trim());
  for (const e of envs)
    if (!ENVS.includes(e))
      throw new CliError(`Unknown environment "${e}" (use ${ENVS.join(', ')}).`);
  const days = Number(opts.expiresInDays);
  if (!Number.isInteger(days) || days < 1 || days > 365)
    throw new CliError('--expires-in-days must be 1 to 365.');
  // GitHub only reads workflows at the repository root; the steps then run in the app's folder.
  // Real paths: git prints the resolved root (macOS /var is /private/var).
  const dir = realpathSync(s.dir);
  const root = gitRoot(dir) ?? dir;
  const appDir = path.relative(root, dir) || '.';
  const file = path.join(root, WORKFLOW);
  if (existsSync(file) && !opts.force)
    throw new CliError(`${WORKFLOW} already exists. Use --force to replace it.`);

  // The workflow deploys to the last environment listed (the others are in the token for manual runs).
  const deploy = envs[envs.length - 1]!;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    githubWorkflow({
      cliRef: opts.cliRef ?? cliRef(),
      branch: opts.branch,
      deploy,
      packageManager: packageManager(s.dir),
      appDir,
    }),
  );
  ctx.io.err(
    `Wrote ${path.relative(ctx.io.cwd, file) || file} (release --deploy ${deploy} on every push to ${opts.branch}).`,
  );

  let token: string | undefined;
  try {
    const created = await s.api.post<{ token: string }>(
      `/v1/orgs/${encodeURIComponent(s.config.org)}/projects/${encodeURIComponent(s.config.project)}/ci-tokens`,
      ciTokenRequest(s.config.app, envs, days),
    );
    token = created.token;
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    ctx.io.err(
      `Couldn't create a CI token from the CLI (${err.message}). For safety, CI tokens are only created from a ` +
        `dashboard session signed in within the last 15 minutes: create one in the dashboard for project ` +
        `"${s.config.project}" with read + publish on ${envs.join(', ')}.`,
    );
  }

  ctx.io.err('\nAdd two secrets to the GitHub repo (Settings → Secrets and variables → Actions):');
  ctx.io.err(
    `  OTA_TOKEN        ${token ? 'the CI token below (shown only now)' : 'the CI token from the dashboard'}`,
  );
  ctx.io.err(`  OTA_SIGNING_KEY  the contents of ${s.config.signing.privateKey}`);
  if (token) ctx.io.out(token);
  ctx.io.err('\nWith the GitHub CLI:');
  ctx.io.err(
    token
      ? '  gh secret set OTA_TOKEN   (paste the token when asked)'
      : '  gh secret set OTA_TOKEN   (paste the dashboard token when asked)',
  );
  ctx.io.err(`  gh secret set OTA_SIGNING_KEY < ${s.config.signing.privateKey}`);
  if (s.config.framework === 'expo')
    ctx.io.err(
      `Commit ${s.config.signing.certificate ?? 'the certificate'}: the app build needs it.`,
    );
}

export const register: Register = (program, action) => {
  const ci = program.command('ci').description('Set up releases from CI');
  ci.command('github')
    .description(
      'Write a GitHub Actions workflow that releases on every push, and set up its token',
    )
    .option(
      '--env <list>',
      'environment(s) the token may publish to; the workflow deploys to the last',
      'production',
    )
    .option('--expires-in-days <n>', 'CI token lifetime (1-365)', '90')
    .option('--branch <name>', 'branch whose pushes release', 'main')
    .option(
      '--cli-ref <ref>',
      'ota-update commit to build the CLI from (default: this CLI’s commit)',
    )
    .option('--force', 'replace an existing workflow file')
    .action(action(async (ctx, opts: CiOpts) => ciGithub(ctx, opts)));
};
