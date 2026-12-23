import { tool } from 'langchain';
import { z } from 'zod';
import { detectChecks, type Check } from '../../checks/detect';
import { javaHomeFor } from '../../checks/java';
import { JVM_COMMAND } from '../../sandbox/java-tmp';
import { parseFailures, tailLines } from '../../checks/parse';
import { scrubbedEnv, type ExecResult, type SandboxSettings } from '../../sandbox';
import { blockedHintMessage } from './shell-tools';
import { foldersOf, rootFor, writableFoldersOf } from '../roots';
import type { ToolConfig } from './tool-helpers';

const CHECK_TIMEOUT_SEC = 300;
const MAX_CHARS = 30_000;
const STATIC_CHECK = /^(typecheck|lint|vet|check|compile|build)$/i;
const COMPILE_CHECK = /^(typecheck|compile|build)$/i;
const TEST_CHECK = /^tests?$/i;

export interface CheckToolDeps {
  sandboxManager: {
    execute(
      req: { command: string; cwd: string; env: Record<string, string>; timeoutSec?: number },
      workspace: string,
      settings: SandboxSettings,
      call?: object
    ): Promise<ExecResult>;
  };
  getSandboxSettings: (threadId?: string) => SandboxSettings;
  rootOf: (threadId: string) => string | null;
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
  deps: CheckToolDeps,
  check: Check,
  cwd: string,
  { folders = [], threadId }: { folders?: string[]; threadId?: string } = {}
): Promise<{ ok: boolean; summary: string; detail: string }> {
  const started = Date.now();
  const run = withCheckEnv(check, cwd);
  const result = await deps.sandboxManager.execute(
    { command: run.command, cwd, env: scrubbedEnv(), timeoutSec: CHECK_TIMEOUT_SEC },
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

type Outcome = { ok: boolean; summary: string; detail: string };

/** Runs the checks by name. Tests are not worth running on code that does not compile, unless they were asked for. */
async function runAll(
  deps: CheckToolDeps,
  checks: Check[],
  options: { cwd: string; folders: string[]; skipsTests: boolean; threadId?: string }
): Promise<Map<string, Outcome>> {
  const { cwd, folders, skipsTests, threadId } = options;
  const staticChecks = checks.filter((check) => STATIC_CHECK.test(check.name));
  const otherChecks = checks.filter((check) => !STATIC_CHECK.test(check.name));
  const byName = new Map<string, Outcome>();
  // Run independent static checks (e.g. typecheck + lint) in parallel.
  const staticResults = await Promise.all(staticChecks.map(async (check) => [check.name, await runCheck(deps, check, cwd, { folders, threadId })] as const));
  for (const [name, result] of staticResults) {
    byName.set(name, result);
  }

  const failedCompile = staticChecks.find((check) => COMPILE_CHECK.test(check.name) && !byName.get(check.name)?.ok);
  for (const check of otherChecks) {
    if (failedCompile && TEST_CHECK.test(check.name) && skipsTests) {
      byName.set(check.name, { ok: true, summary: `⊘ ${check.name} (skipped: ${failedCompile.name} failed)`, detail: '' });
    } else {
      byName.set(check.name, await runCheck(deps, check, cwd, { folders, threadId }));
    }
  }

  return byName;
}

/** The folder to check: the chat's own, or the added one that was named. */
function checkTarget(deps: CheckToolDeps, cfg: ToolConfig, folder: string | undefined): { cwd: string } | { error: string } {
  const threadId = cfg?.configurable?.thread_id;
  const main = cfg?.configurable?.workspace ?? (threadId ? deps.rootOf(String(threadId)) : null);
  if (!main) {
    return { error: 'Error: This chat has no working folder.' };
  }

  const at = rootFor(main, foldersOf(cfg), folder);
  if (folder && !at.added && folder !== main) {
    return { error: `Error: ${folder} is not one of the project's folders.` };
  }

  return { cwd: at.root };
}

/** `run_checks`: runs the project's own type check, lint and tests in the sandbox and reports what failed. */
export function checkTools(deps: CheckToolDeps) {
  return [
    tool(
      async (input: { only?: string[]; folder?: string }, cfg: ToolConfig): Promise<string> => {
        const target = checkTarget(deps, cfg, input.folder);
        if ('error' in target) {
          return target.error;
        }

        const { cwd } = target;
        const all = detectChecks(cwd);
        if (!all.length) {
          return 'No checks found. The project has no test, lint or typecheck script that I recognize. Run the right command with bash, or list them in .pengy/checks.json as {"checks":[{"name":"test","command":"..."}]}.';
        }

        const wanted = input.only?.map((name) => name.toLowerCase());
        const checks = wanted ? all.filter((check) => wanted.includes(check.name.toLowerCase())) : all;
        if (!checks.length) {
          return `No check named ${input.only?.join(', ')}. Available: ${all.map((check) => check.name).join(', ')}.`;
        }

        const byName = await runAll(deps, checks, {
          cwd,
          folders: writableFoldersOf(cfg),
          skipsTests: !wanted,
          threadId: cfg?.configurable?.thread_id ? String(cfg.configurable.thread_id) : undefined
        });

        const results = checks.map((check) => byName.get(check.name)!);
        const failed = results.filter((result) => !result.ok);
        const head = `${failed.length ? `${failed.length} of ${results.length} checks failed` : `All ${results.length} checks passed`}: ${results.map((result) => result.summary).join(', ')}`;
        const out = [head, ...failed.map((result) => result.detail)].join('\n\n');

        return out.length > MAX_CHARS ? `${out.slice(0, MAX_CHARS)}\n[Output truncated]` : out;
      },
      {
        name: 'run_checks',
        description:
          'Run the project\'s checks (type check, lint, tests) in the sandbox and report which pass and what failed. Checks are detected from package.json, pyproject.toml, Cargo.toml, go.mod, pom.xml or Gradle files, or listed in .pengy/checks.json. Run this after changing code, and fix failures before saying the work is done. Use only to run a subset, e.g. ["test"]. Network is off; use bash if a test needs it.',
        schema: z.object({
          only: z.array(z.string()).optional().describe('Names of the checks to run, e.g. ["typecheck", "test"]. Omit to run all.'),
          folder: z.string().optional().describe('An added folder of the project to check, as its absolute path. Omit for the main folder.')
        })
      }
    )
  ];
}
