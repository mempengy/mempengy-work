/**
 * Runs one task on the real code agent (the same AgentService, tools and middleware the app uses) in a throwaway git folder, and
 * records what it cost and whether the result passes the task's own check. The model is the only thing swapped in.
 */
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AgentService } from '@mempengy/core/agent/service';
import { askTools } from '@mempengy/core/agent/tools/ask-tools';
import { checkTools } from '@mempengy/core/agent/tools/check-tools';
import { editTools } from '@mempengy/core/agent/tools/edit-tools';
import { gitTools, gitWriteTools } from '@mempengy/features/git/tools';
import { lspTools } from '@mempengy/features/lsp/tools';
import { searchTools } from '@mempengy/core/agent/tools/search-tools';
import { shellTools } from '@mempengy/core/agent/tools/shell-tools';
import { toolGroupTools } from '@mempengy/core/agent/tool-groups';
import { contextLimit } from '@mempengy/core/agent/context';
import { modelInfo, profileFor, type ModelProfile } from '@mempengy/core/agent/profiles';
import type { AppModels } from './models';
import { LspService } from '@mempengy/features/lsp/service';
import { SandboxManager, scrubbedEnv } from '@mempengy/core/sandbox';
import { SearchService } from '@mempengy/core/search';
import { localSearch } from '@mempengy/core/workspace';
import type { AgentEvent } from '@mempengy/shared/events';
import type { VerificationObservation } from '@mempengy/core/agent/verification/verification';
import { HELPER_ROLES, type HelperModels } from '@mempengy/shared/ipc/settings';
import { Meter, sumUsage, type ModelUsage } from './meter';
import type { EvalTask } from './tasks';
import { applyCandidate, type EvalArm, type EvalCandidate } from './candidates';
import { RunObserver, type RunObservationFields } from './observations';

export interface RunResult extends RunObservationFields {
  task: string;
  model: string;
  /** The profile the run used. Missing in results saved before profiles. */
  profile?: string;
  /** Candidate for a paired experiment, when this result belongs to one. */
  candidate?: string;
  /** Paired arm; absent on ordinary single-profile runs. */
  arm?: EvalArm;
  /** Hash of the initial fixture files. Missing in older result files. */
  fixtureVersion?: string;
  rep: number;
  pass: boolean;
  detail: string;
  /** How the run ended: done, asked (the agent stopped to ask the user), stopped, error or timeout. */
  ended: 'done' | 'asked' | 'stopped' | 'error' | 'timeout';
  seconds: number;
  modelIntervals?: Array<{ model: string; callId: string; startedAtMs: number; endedAtMs?: number; helper?: boolean }>;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  /** What each model used; the token and call totals above are its sum. Missing in results saved before it. */
  usage?: Record<string, ModelUsage>;
  /** The models helpers ran on, when not the run's own. */
  helpers?: Partial<HelperModels>;
  toolCalls: number;
  toolErrors: number;
  tools: Record<string, number>;
  /** Results that carried the loop guard's note, and calls it refused. */
  loopWarnings: number;
  loopRefusals: number;
  compactions: number;
  /** The most tokens one model call sent (how close the run came to the window). */
  peakInput: number;
  error?: string;
  at: string;
  /** The working folder, when it was kept. */
  folder?: string;
}

export interface RunOptions {
  model: string;
  resolveModel: (id: string) => Promise<BaseLanguageModel> | BaseLanguageModel;
  /** Models of their own for helper work, as the app's Settings has them. */
  helperModels?: Partial<HelperModels>;
  rep?: number;
  /** What the app knows about the model (window, images). Without it, guesses from the model's name. */
  facts?: Pick<AppModels, 'contextLimit' | 'seesImages' | 'takesImagesInToolResults'>;
  /** Use this profile in place of the one that applies to the model. */
  profile?: ModelProfile;
  candidate?: EvalCandidate;
  arm?: EvalArm;
  /** Stop a run after this long. */
  timeoutMs?: number;
  /** Tokens before the agent asks whether to go on (the app's own limit by default). */
  runBudget?: number;
  /** Leave the folder behind, to look at what the agent did. */
  keep?: boolean;
}

const SHUTDOWN_GRACE_MS = 5_000;

interface TimedRunResult {
  timedOut: boolean;
  settled: boolean;
  failed: boolean;
  error?: unknown;
}

/** Stops timed-out work and waits briefly for it to settle before the caller touches its files. */
export async function settleRunWithTimeout(
  run: Promise<unknown>,
  timeoutMs: number,
  stop: () => void,
  shutdownGraceMs = SHUTDOWN_GRACE_MS
): Promise<TimedRunResult> {
  let timeout: NodeJS.Timeout | undefined;
  let shutdownTimer: NodeJS.Timeout | undefined;
  const settlement = run.then(
    () => ({ kind: 'settled' as const }),
    (error: unknown) => ({ kind: 'rejected' as const, error })
  );
  const first = await Promise.race([
    settlement,
    new Promise<{ kind: 'timeout' }>((resolve) => (timeout = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs)))
  ]);
  clearTimeout(timeout);
  if (first.kind !== 'timeout') {
    return { timedOut: false, settled: true, failed: first.kind === 'rejected', ...(first.kind === 'rejected' ? { error: first.error } : {}) };
  }

  stop();
  const afterStop = await Promise.race([
    settlement,
    new Promise<{ kind: 'shutdown-timeout' }>((resolve) => (shutdownTimer = setTimeout(() => resolve({ kind: 'shutdown-timeout' }), shutdownGraceMs)))
  ]);
  clearTimeout(shutdownTimer);

  return {
    timedOut: true,
    settled: afterStop.kind !== 'shutdown-timeout',
    failed: afterStop.kind === 'rejected',
    ...(afterStop.kind === 'rejected' ? { error: afterStop.error } : {})
  };
}

/** Starts and stops one evaluation thread by the same ID, including when its timeout fires. */
export function runThreadWithTimeout(options: {
  threadId: string;
  send: (threadId: string) => Promise<unknown>;
  stop: (threadId: string) => void;
  timeoutMs: number;
  shutdownGraceMs?: number;
}): Promise<TimedRunResult> {
  return settleRunWithTimeout(options.send(options.threadId), options.timeoutMs, () => options.stop(options.threadId), options.shutdownGraceMs);
}

export function materializeTask(dir: string, task: Pick<EvalTask, 'files' | 'initializeGit' | 'userOwnedFiles'>): void {
  for (const [file, body] of Object.entries(task.files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), body);
  }

  if (task.initializeGit === false) {
    for (const [file, body] of Object.entries(task.userOwnedFiles ?? {})) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), body);
    }

    return;
  }

  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=eval', '-c', 'user.email=eval@example.com', ...args], { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
  for (const [file, body] of Object.entries(task.userOwnedFiles ?? {})) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), body);
  }
}

/** The agent as the app builds it for code mode, over the run's folder. */
function createCodeAgent(
  task: EvalTask,
  options: RunOptions,
  run: { dir: string; spill: string; meter: Meter; onToolOutcome: (observation: VerificationObservation) => void }
) {
  const { dir, spill, meter } = run;
  const sandbox = new SandboxManager();
  const settings = () => ({ enabled: true, network: false });
  const rootOf = () => dir;
  const search = new SearchService();
  const lsp = new LspService({ spawn: (cwd, command) => sandbox.spawn({ command, cwd, env: scrubbedEnv(), interactive: true }, cwd, settings()) });
  const windowOf = (id: string) => options.facts?.contextLimit(id) ?? contextLimit(id);
  // Matched on the model's real window: a task that shrinks the window to force summaries must not turn every model into `local`.
  const normalProfile = options.profile ?? profileFor(modelInfo(options.model, windowOf(options.model)));
  const profile = options.arm === 'candidate' && options.candidate ? applyCandidate(normalProfile, options.candidate) : normalProfile;
  const svc = new AgentService({
    // The profile asked for is the run's model's; a helper's own model is tuned as the app would tune it.
    profileFor: (id, window) => (id === options.model ? profile : profileFor(modelInfo(id, window))),
    helperModels: () => options.helperModels ?? {},
    ...(options.facts ? { seesImages: options.facts.seesImages, takesImagesInToolResults: options.facts.takesImagesInToolResults } : {}),
    resolveModel: options.resolveModel,
    callbacks: [meter],
    onToolOutcome: run.onToolOutcome,
    tools: () => [
      ...shellTools({ networkApprovals: { isAllowed: () => false }, exec: sandbox, getSandboxSettings: settings, rootOf }),
      ...editTools(),
      ...searchTools(localSearch(search)),
      ...lspTools(lsp, search),
      ...gitTools(),
      ...gitWriteTools(),
      ...checkTools({ exec: sandbox, getSandboxSettings: settings, rootOf }),
      ...askTools(),
      ...toolGroupTools()
    ],
    diagnostics: { exec: sandbox, getSandboxSettings: settings },
    contextLimit: (id) => (id === options.model && task.contextLimit ? task.contextLimit : windowOf(id)),
    spillDir: spill,
    runBudget: options.runBudget
  });

  return { svc, lsp, profile };
}

/** A result with nothing counted yet. */
function blankResult(task: EvalTask, options: RunOptions, profileId: string): RunResult {
  return {
    task: task.id,
    model: options.model,
    ...(options.helperModels ? { helpers: options.helperModels } : {}),
    profile: profileId,
    ...(options.candidate ? { candidate: options.candidate.id } : {}),
    ...(options.arm ? { arm: options.arm } : {}),
    fixtureVersion: createHash('sha256')
      .update(
        JSON.stringify(
          task.userOwnedFiles
            ? {
                files: Object.entries(task.files).sort(([first], [second]) => first.localeCompare(second)),
                userOwnedFiles: Object.entries(task.userOwnedFiles).sort(([first], [second]) => first.localeCompare(second))
              }
            : Object.entries(task.files).sort(([first], [second]) => first.localeCompare(second))
        )
      )
      .digest('hex'),
    rep: options.rep ?? 0,
    pass: false,
    detail: '',
    ended: 'done',
    seconds: 0,
    modelCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    toolCalls: 0,
    toolErrors: 0,
    tools: {},
    loopWarnings: 0,
    loopRefusals: 0,
    compactions: 0,
    peakInput: 0,
    at: new Date().toISOString()
  };
}

function recordUsage(result: RunResult, meter: Meter): void {
  result.usage = meter.snapshot();
  const total = sumUsage(Object.values(result.usage));
  result.modelCalls = total.calls;
  result.inputTokens = total.input;
  result.outputTokens = total.output;
  result.cachedTokens = total.cached;
}

async function gradeRun(task: EvalTask, result: RunResult, grading: { dir: string; answer: string; canCleanUp: boolean }): Promise<void> {
  if (result.ended === 'timeout') {
    result.pass = false;
    result.detail = grading.canCleanUp ? 'run timed out and was stopped before grading' : (result.error ?? 'run timed out before grading');

    return;
  }

  try {
    const verdict = await task.verify(grading.dir, grading.answer);
    result.pass = verdict.pass && result.ended !== 'error';
    result.detail = verdict.detail;
  } catch (e) {
    result.detail = `check failed to run: ${(e as Error).message}`;
  }
}

function finishRunMetrics(result: RunResult, meter: Meter, observer: RunObserver, startedAt: number): void {
  result.wallTimeMs = performance.now() - startedAt;
  result.seconds = Math.round(result.wallTimeMs / 100) / 10;
  result.modelIntervals = meter.snapshotIntervals(observer.startedAt);
  recordUsage(result, meter);
  observer.finish();
  if (result.ended !== 'timeout') {
    observer.acceptsEvents = false;
  }
}

export async function runTask(task: EvalTask, options: RunOptions): Promise<RunResult> {
  const dir = mkdtempSync(join(tmpdir(), `pengy-eval-${task.id}-`));
  const spill = mkdtempSync(join(tmpdir(), 'pengy-eval-spill-'));
  materializeTask(dir, task);
  const helperIds = HELPER_ROLES.map((role) => options.helperModels?.[role]).filter((id): id is string => !!id);
  const meter = new Meter([...new Set([options.model, ...helperIds])]);
  let onToolOutcome: (observation: VerificationObservation) => void = () => {};
  const { svc, lsp, profile } = createCodeAgent(task, options, {
    dir,
    spill,
    meter,
    onToolOutcome: (observation) => onToolOutcome(observation)
  });

  const result = blankResult(task, options, profile.id);
  const observer = new RunObserver(result);
  onToolOutcome = (observation) => observer.verification.observe(observation);
  const emit = (event: AgentEvent) => observer.accept(event);

  const t0 = performance.now();
  let canCleanUp = true;
  const threadId = `eval-${task.id}-${result.rep}`;
  try {
    const runResult = await runThreadWithTimeout({
      threadId,
      send: (id) =>
        svc.send(
          {
            threadId: id,
            workspace: dir,
            model: options.model,
            permission: 'auto',
            mode: 'code',
            sandbox: { enabled: true, network: false }
          },
          task.prompt,
          emit
        ),
      stop: (id) => svc.stop(id),
      timeoutMs: options.timeoutMs ?? 15 * 60_000
    });
    if (runResult.timedOut) {
      result.ended = 'timeout';
      observer.acceptsEvents = false;

      if (!runResult.settled) {
        canCleanUp = false;
        result.error = `Run did not settle within ${SHUTDOWN_GRACE_MS}ms after stop; retained folder for diagnosis.`;
      }
    } else if (runResult.failed) {
      throw runResult.error;
    }
  } catch (e) {
    result.ended = 'error';
    result.error = String((e as Error)?.message ?? e).slice(0, 300);
  } finally {
    if (canCleanUp) {
      lsp.dispose();
    }
  }

  finishRunMetrics(result, meter, observer, t0);

  await gradeRun(task, result, { dir, answer: observer.answer, canCleanUp });

  if (options.keep || !canCleanUp) {
    result.folder = dir;
  } else {
    rmSync(dir, { recursive: true, force: true });
    rmSync(spill, { recursive: true, force: true });
  }

  return result;
}
