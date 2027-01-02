// Running a project's checks and telling what failed, for the run_checks tool and for the checks after a delegated edit.
import { localContext, type WorkspaceContext, type WorkspaceExec } from '../workspace';
import type { Check } from './detect';
import { parseFailures, tailLines } from './parse';
import { JVM_COMMAND } from '../sandbox/java-tmp';
import { scrubbedEnv, type SandboxSettings } from '../sandbox';
import { blockedHintMessage } from '../agent/tools/shell-tools';

const CHECK_TIMEOUT_SEC = 300;
/** About 2.5k tokens: each failed run stays in the history the model rereads until it is cleared. */
const MAX_CHARS = 10_000;
const STATIC_CHECK = /^(typecheck|lint|vet|check|compile|build)$/i;
const COMPILE_CHECK = /^(typecheck|compile|build)$/i;
const TEST_CHECK = /^tests?$/i;

export interface CheckRunnerDeps {
  /** Where the commands run. */
  exec: Pick<WorkspaceExec, 'execute'>;
  getSandboxSettings: (threadId?: string) => SandboxSettings;
  /** What the project says about its checks and its JDK. Read from this machine's folders when not given. */
  context?: Pick<WorkspaceContext, 'checks' | 'javaHome'>;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * The command with its environment set. A check that starts a JVM runs on the JDK the project asks for (its .sdkmanrc, pom, Gradle
 * file or CI image) when one is installed: the machine's default may be newer than the project supports (Lombok fails to compile
 * under Java 26, for one). A JAVA_HOME the user set in .pengy/checks.json wins.
 */
export function withCheckEnv(check: Check, jdk: { home: string; major: number } | null): { command: string; note: string } {
  const env = { ...check.env };
  let note = '';
  if (!env.JAVA_HOME && JVM_COMMAND.test(check.command)) {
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
): Promise<Outcome & { exitCode: number | null }> {
  const started = Date.now();
  const jdk = !check.env?.JAVA_HOME && JVM_COMMAND.test(check.command) ? await (deps.context ?? localContext).javaHome(cwd) : null;
  const run = withCheckEnv(check, jdk);
  const result = await deps.exec.execute(
    { command: run.command, cwd, env: scrubbedEnv(), timeoutSec: CHECK_TIMEOUT_SEC, signal },
    cwd,
    deps.getSandboxSettings(threadId),
    { folders }
  );
  const took = seconds(Date.now() - started);
  const timedOut = result.exitCode === null;
  if (result.exitCode === 0) {
    return { ok: true, summary: `✔ ${check.name} (${took})`, detail: '', exitCode: 0 };
  }

  const failures = parseFailures(result.output);
  const why = timedOut ? `timed out or was stopped after ${took}` : `exit ${result.exitCode}`;
  const body = failures.length
    ? `${failures.join('\n')}${failures.length >= 30 ? '\n[first 30 shown]' : ''}`
    : `(no known error format; last lines of output)\n${tailLines(result.output)}`;

  return {
    ok: false,
    summary: `✖ ${check.name} (${took}, ${why})`,
    detail: `--- ${check.name}: ${check.command}${run.note}\n${body}${blockedHintMessage(result.blockedHint, failures.length > 0)}`,
    exitCode: result.exitCode
  };
}

export type Outcome = { ok: boolean; summary: string; detail: string; exitCode?: number | null };

export interface CheckRow {
  id: string;
  name: string;
  status: 'passed' | 'failed' | 'skipped' | 'incomplete';
  exitCode: number | null;
  location?: string;
  diagnosticCode?: string;
}

export interface CheckReport {
  root: string;
  scope: 'all' | 'subset';
  unmatched: string[];
  rows: CheckRow[];
}

interface RunOptions {
  cwd: string;
  folders: string[];
  skipsTests: boolean;
  threadId?: string;
  signal?: AbortSignal;
  source?: string;
  ids?: string[];
  scope?: 'all' | 'subset';
  unmatched?: string[];
}

interface IndexedOutcome extends Outcome {
  row: CheckRow;
}

function failureMetadata(detail: string): Pick<CheckRow, 'location' | 'diagnosticCode'> {
  const location = detail.match(/\bFAILED\s+([^\s]+)/)?.[1] ?? detail.match(/(?:^|\n)([\w./-]+(?:\([^\n)]*\)|:\d+(?::\d+)?))(?::|\s)/)?.[1];
  const diagnosticCode = detail.match(/\b(?:TS\d+|E\d{4}|[A-Z]+\d{3,})\b/)?.[0];

  return { ...(location ? { location } : {}), ...(diagnosticCode ? { diagnosticCode } : {}) };
}

/** Runs the checks and describes them: a line that says how they went, then what failed. Tests are not worth running on code that does not compile, unless they were asked for. */
async function runAll(deps: CheckRunnerDeps, checks: Check[], options: RunOptions): Promise<IndexedOutcome[]> {
  const { cwd, folders, skipsTests, threadId, signal } = options;
  const at = { folders, threadId, signal };
  const indexed = checks.map((check, index) => ({ check, index }));
  const staticChecks = indexed.filter(({ check }) => STATIC_CHECK.test(check.name));
  const otherChecks = indexed.filter(({ check }) => !STATIC_CHECK.test(check.name));
  const results: IndexedOutcome[] = new Array(checks.length);
  // Run independent static checks (e.g. typecheck + lint) in parallel.
  const staticResults = await Promise.all(staticChecks.map(async ({ check, index }) => [index, await runCheck(deps, check, cwd, at)] as const));
  for (const [index, result] of staticResults) {
    results[index] = indexedOutcome(result, checks[index], options, index);
  }

  const failedCompile = staticChecks.find(({ check, index }) => COMPILE_CHECK.test(check.name) && !results[index].ok)?.check;
  for (const { check, index } of otherChecks) {
    if (failedCompile && TEST_CHECK.test(check.name) && skipsTests) {
      results[index] = indexedOutcome(
        { ok: true, summary: `⊘ ${check.name} (skipped: ${failedCompile.name} failed)`, detail: '' },
        check,
        options,
        index,
        'skipped'
      );
    } else {
      results[index] = indexedOutcome(await runCheck(deps, check, cwd, at), check, options, index);
    }
  }

  return results;
}

function indexedOutcome(result: Outcome, check: Check, options: RunOptions, index: number, forcedStatus?: CheckRow['status']): IndexedOutcome {
  const status = forcedStatus ?? (result.ok ? 'passed' : result.exitCode === null ? 'incomplete' : 'failed');

  return {
    ...result,
    row: {
      id: `${options.cwd}#${options.ids?.[index] ?? `${options.source ?? 'checks'}:${index}`}`,
      name: check.name,
      status,
      exitCode: status === 'skipped' ? null : (result.exitCode ?? null),
      ...(status === 'failed' || status === 'incomplete' ? failureMetadata(result.detail) : {})
    }
  };
}

export async function runChecks(
  deps: CheckRunnerDeps,
  checks: Check[],
  options: RunOptions
): Promise<{ failed: number; head: string; details: string[]; outcomes: CheckRow[]; report: CheckReport }> {
  const results = await runAll(deps, checks, options);
  const failed = results.filter((result) => result.row.status === 'failed' || result.row.status === 'incomplete');
  const verdict =
    results.length === 0 ? 'No checks ran' : failed.length ? `${failed.length} of ${results.length} checks failed` : `All ${results.length} checks passed`;
  const rows = results.map((result) => result.row);

  return {
    failed: failed.length,
    head: `${verdict}: ${results.map((result) => result.summary).join(', ')}${options.unmatched?.length ? `; unmatched: ${options.unmatched.join(', ')}` : ''}`,
    details: failed.map((result) => result.detail),
    outcomes: rows,
    report: { root: options.cwd, scope: options.scope ?? 'all', unmatched: [...(options.unmatched ?? [])], rows }
  };
}

/** The report of a run of checks, cut to a length a model can take. */
export function formatChecks({ head, details }: { head: string; details: string[] }, maxChars = MAX_CHARS): string {
  const report = [head, ...details].join('\n\n');
  if (report.length <= maxChars) {
    return report;
  }

  // Every failed check gets a share, so one long failure cannot hide the others; a share is cut at a line break.
  const share = Math.max(400, Math.floor((maxChars - head.length) / Math.max(1, details.length)));
  const shown = details.map((detail) => {
    if (detail.length <= share) {
      return detail;
    }

    const cut = detail.lastIndexOf('\n', share);
    const kept = detail.slice(0, cut > share / 2 ? cut : share);
    const hidden = detail.slice(kept.length).split('\n').filter(Boolean).length;

    return `${kept}\n[${hidden} more line${hidden === 1 ? '' : 's'}: run run_checks with only that check, or the command with bash, to see them]`;
  });

  return [head, ...shown].join('\n\n');
}
