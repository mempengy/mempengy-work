// Running a project's checks and telling what failed, for the run_checks tool and for the checks after a delegated edit.
import type { Check } from './detect';
import { javaHomeFor } from './java';
import { parseFailures, tailLines } from './parse';
import { JVM_COMMAND } from '../sandbox/java-tmp';
import { scrubbedEnv, type ExecResult, type SandboxSettings } from '../sandbox';
import { blockedHintMessage } from '../agent/tools/shell-tools';

const CHECK_TIMEOUT_SEC = 300;
const MAX_CHARS = 30_000;
const STATIC_CHECK = /^(typecheck|lint|vet|check|compile|build)$/i;
const COMPILE_CHECK = /^(typecheck|compile|build)$/i;
const TEST_CHECK = /^tests?$/i;

export interface CheckRunnerDeps {
  sandboxManager: {
    execute(
      req: { command: string; cwd: string; env: Record<string, string>; timeoutSec?: number; signal?: AbortSignal },
      workspace: string,
      settings: SandboxSettings,
      call?: object
    ): Promise<ExecResult>;
  };
  getSandboxSettings: (threadId?: string) => SandboxSettings;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * The command with its environment set. A check that starts a JVM runs on the JDK the project asks for (its .sdkmanrc, pom, Gradle
 * file or CI image) when one is installed: the machine's default may be newer than the project supports (Lombok fails to compile
 * under Java 26, for one). A JAVA_HOME the user set in .pengy/checks.json wins.
 */
export function withCheckEnv(check: Check, cwd: string, dirs?: string[]): { command: string; note: string } {
  const env = { ...check.env };
  let note = '';
  if (!env.JAVA_HOME && JVM_COMMAND.test(check.command)) {
    const jdk = javaHomeFor(cwd, dirs);
    if (jdk) {
      env.JAVA_HOME = jdk.home;
      env.PATH = `${jdk.home}/bin:$PATH`;
      note = ` (JDK ${jdk.major}, ${jdk.home})`;
    }
  }

  const lines = Object.entries(env).map(([key, value]) =>
    key === 'PATH' && value.includes('$PATH')
      ? `export PATH="${value.replace(/(["\\`])/g, '\\$1').replace('\\$PATH', '$PATH')}"`
      : `export ${key}=${quote(value)}`
  );

  return { command: lines.length ? `${lines.join('\n')}\n${check.command}` : check.command, note };
}

/** Runs one check and describes it for the model: pass or fail, and for a failure what went wrong. */
export async function runCheck(
  deps: CheckRunnerDeps,
  check: Check,
  cwd: string,
  { folders = [], threadId, signal }: { folders?: string[]; threadId?: string; signal?: AbortSignal } = {}
): Promise<{ ok: boolean; summary: string; detail: string }> {
  const started = Date.now();
  const run = withCheckEnv(check, cwd);
  const result = await deps.sandboxManager.execute(
    { command: run.command, cwd, env: scrubbedEnv(), timeoutSec: CHECK_TIMEOUT_SEC, signal },
    cwd,
    deps.getSandboxSettings(threadId),
    { folders }
  );
  const took = seconds(Date.now() - started);
  const timedOut = result.exitCode === null;
  if (result.exitCode === 0) {
    return { ok: true, summary: `✔ ${check.name} (${took})`, detail: '' };
  }

  const failures = parseFailures(result.output);
  const why = timedOut ? `timed out or was stopped after ${took}` : `exit ${result.exitCode}`;
  const body = failures.length
    ? `${failures.join('\n')}${failures.length >= 30 ? '\n[first 30 shown]' : ''}`
    : `(no known error format; last lines of output)\n${tailLines(result.output)}`;

  return {
    ok: false,
    summary: `✖ ${check.name} (${took}, ${why})`,
    detail: `--- ${check.name}: ${check.command}${run.note}\n${body}${blockedHintMessage(result.blockedHint, failures.length > 0)}`
  };
}

export type Outcome = { ok: boolean; summary: string; detail: string };

interface RunOptions {
  cwd: string;
  folders: string[];
  skipsTests: boolean;
  threadId?: string;
  signal?: AbortSignal;
}

/** Runs the checks and describes them: a line that says how they went, then what failed. Tests are not worth running on code that does not compile, unless they were asked for. */
async function runAll(deps: CheckRunnerDeps, checks: Check[], options: RunOptions): Promise<Map<string, Outcome>> {
  const { cwd, folders, skipsTests, threadId, signal } = options;
  const at = { folders, threadId, signal };
  const staticChecks = checks.filter((check) => STATIC_CHECK.test(check.name));
  const otherChecks = checks.filter((check) => !STATIC_CHECK.test(check.name));
  const byName = new Map<string, Outcome>();
  // Run independent static checks (e.g. typecheck + lint) in parallel.
  const staticResults = await Promise.all(staticChecks.map(async (check) => [check.name, await runCheck(deps, check, cwd, at)] as const));
  for (const [name, result] of staticResults) {
    byName.set(name, result);
  }

  const failedCompile = staticChecks.find((check) => COMPILE_CHECK.test(check.name) && !byName.get(check.name)?.ok);
  for (const check of otherChecks) {
    if (failedCompile && TEST_CHECK.test(check.name) && skipsTests) {
      byName.set(check.name, { ok: true, summary: `⊘ ${check.name} (skipped: ${failedCompile.name} failed)`, detail: '' });
    } else {
      byName.set(check.name, await runCheck(deps, check, cwd, at));
    }
  }

  return byName;
}

export async function runChecks(deps: CheckRunnerDeps, checks: Check[], options: RunOptions): Promise<{ failed: number; head: string; details: string[] }> {
  const byName = await runAll(deps, checks, options);
  const results = checks.map((check) => byName.get(check.name)!);
  const failed = results.filter((result) => !result.ok);
  const verdict = failed.length ? `${failed.length} of ${results.length} checks failed` : `All ${results.length} checks passed`;

  return { failed: failed.length, head: `${verdict}: ${results.map((result) => result.summary).join(', ')}`, details: failed.map((result) => result.detail) };
}

/** The report of a run of checks, cut to a length a model can take. */
export function formatChecks({ head, details }: { head: string; details: string[] }): string {
  const report = [head, ...details].join('\n\n');

  return report.length > MAX_CHARS ? `${report.slice(0, MAX_CHARS)}\n[Output truncated]` : report;
}
