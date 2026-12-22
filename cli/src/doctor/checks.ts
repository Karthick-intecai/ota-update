export type CheckStatus = 'ok' | 'warn' | 'missing' | 'fail';

export interface CheckResult {
  name: string;
  status: CheckStatus;
  detail: string;
  hint?: string;
}

export type Exec = (
  cmd: string,
  args: string[],
) => Promise<{ code: number; stdout: string; stderr: string }>;

export interface CheckOptions {
  nodeVersion: string;
  platform: NodeJS.Platform;
  dirExists: (path: string) => boolean;
}

type Probe = { ok: true; out: string } | { ok: false; installed: boolean; out: string };

/** Runs a command and never throws: ENOENT (binary not installed) becomes installed=false. */
async function probe(exec: Exec, cmd: string, args: string[]): Promise<Probe> {
  try {
    const r = await exec(cmd, args);
    const out = `${r.stdout}\n${r.stderr}`.trim();
    return r.code === 0 ? { ok: true, out } : { ok: false, installed: true, out };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { ok: false, installed: code !== 'ENOENT', out: String((err as Error).message) };
  }
}

const firstLine = (s: string) => s.split('\n')[0]?.trim() ?? '';

function majorOf(version: string): number {
  const m = /(\d+)(?:\.(\d+))?/.exec(version);
  if (!m) return NaN;
  // Legacy Java reports "1.8" for Java 8.
  return m[1] === '1' && m[2] ? Number(m[2]) : Number(m[1]);
}

async function toolCheck(
  exec: Exec,
  name: string,
  cmd: string,
  args: string[],
  hint: string,
): Promise<CheckResult> {
  const p = await probe(exec, cmd, args);
  if (p.ok) return { name, status: 'ok', detail: firstLine(p.out) };
  return p.installed
    ? { name, status: 'fail', detail: firstLine(p.out) || 'command failed', hint }
    : { name, status: 'missing', detail: `${cmd} not found`, hint };
}

export async function runChecks(
  exec: Exec,
  env: NodeJS.ProcessEnv,
  opts: CheckOptions,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];

  // pnpm 11 (our package manager) requires Node >= 22.13.
  const [nodeMajor = 0, nodeMinor = 0] = opts.nodeVersion.replace(/^v/, '').split('.').map(Number);
  const nodeOk = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 13);
  results.push(
    nodeOk
      ? { name: 'Node >= 22.13', status: 'ok', detail: opts.nodeVersion }
      : {
          name: 'Node >= 22.13',
          status: 'fail',
          detail: opts.nodeVersion,
          hint: 'Install Node 22.13+ (24 recommended, see .nvmrc)',
        },
  );

  results.push(
    await toolCheck(exec, 'pnpm', 'pnpm', ['--version'], 'Install pnpm: corepack enable'),
  );
  results.push(
    await toolCheck(exec, 'Docker CLI', 'docker', ['--version'], 'Install Docker Desktop'),
  );

  const daemon = await probe(exec, 'docker', ['info']);
  results.push(
    daemon.ok
      ? { name: 'Docker daemon', status: 'ok', detail: 'running' }
      : {
          name: 'Docker daemon',
          status: daemon.installed ? 'fail' : 'missing',
          detail: 'not running',
          hint: 'Start Docker Desktop, then run `pnpm infra:up`',
        },
  );

  const java = await probe(exec, 'java', ['-version']);
  if (java.ok) {
    const major = majorOf(java.out.replace(/^[^"]*"/, ''));
    results.push(
      major >= 17
        ? { name: 'Java 17+', status: 'ok', detail: firstLine(java.out) }
        : {
            name: 'Java 17+',
            status: 'fail',
            detail: firstLine(java.out),
            hint: 'Install JDK 17 (Android builds)',
          },
    );
  } else {
    results.push({
      name: 'Java 17+',
      status: java.installed ? 'fail' : 'missing',
      detail: 'java not found',
      hint: 'Install JDK 17 (Android builds)',
    });
  }

  const androidHome = env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT;
  results.push(
    androidHome && opts.dirExists(androidHome)
      ? { name: 'Android SDK', status: 'ok', detail: androidHome }
      : {
          name: 'Android SDK',
          status: 'missing',
          detail: androidHome ? `${androidHome} does not exist` : 'ANDROID_HOME not set',
          hint: 'Install Android Studio and set ANDROID_HOME (e.g. ~/Library/Android/sdk)',
        },
  );

  results.push(
    await toolCheck(exec, 'adb', 'adb', ['--version'], 'Add $ANDROID_HOME/platform-tools to PATH'),
  );

  if (opts.platform === 'darwin') {
    results.push(
      await toolCheck(
        exec,
        'Xcode',
        'xcodebuild',
        ['-version'],
        'Install Xcode from the App Store',
      ),
    );
    results.push(
      await toolCheck(
        exec,
        'CocoaPods',
        'pod',
        ['--version'],
        'Install CocoaPods: brew install cocoapods',
      ),
    );
  } else {
    results.push({ name: 'Xcode', status: 'warn', detail: 'macOS only — iOS builds unavailable' });
    results.push({
      name: 'CocoaPods',
      status: 'warn',
      detail: 'macOS only — iOS builds unavailable',
    });
  }

  return results;
}

export function doctorExitCode(results: CheckResult[]): 0 | 1 {
  return results.some((r) => r.status === 'fail' || r.status === 'missing') ? 1 : 0;
}
