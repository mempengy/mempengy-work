/**
 * Runs one task on the real code agent (the same AgentService, tools and middleware the app uses) in a throwaway git folder, and
 * records what it cost and whether the result passes the task's own check. The model is the only thing swapped in.
 */
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AgentService } from '../../src/main/agent/service';
import { askTools } from '../../src/main/agent/tools/ask-tools';
import { checkTools } from '../../src/main/agent/tools/check-tools';
import { editTools } from '../../src/main/agent/tools/edit-tools';
import { gitTools, gitWriteTools } from '../../src/main/agent/tools/git-tools';
import { lspTools } from '../../src/main/agent/tools/lsp-tools';
import { searchTools } from '../../src/main/agent/tools/search-tools';
import { shellTools } from '../../src/main/agent/tools/shell-tools';
import { toolGroupTools } from '../../src/main/agent/tool-groups';
import { contextLimit } from '../../src/main/agent/context';
import { modelInfo, profileFor, type ModelProfile } from '../../src/main/agent/profiles';
import type { AppModels } from './models';
import { LspService } from '../../src/main/lsp/service';
import { SandboxManager, scrubbedEnv } from '../../src/main/sandbox';
import { SearchService } from '../../src/main/search';
import type { AgentEvent } from '../../src/shared/events';
import { HELPER_ROLES, type HelperModels } from '../../src/shared/ipc/settings';
import { Meter, sumUsage, type ModelUsage } from './meter';
import type { EvalTask } from './tasks';

export interface RunResult {
  task: string;
  model: string;
  /** The profile the run used. Missing in results saved before profiles. */
  profile?: string;
  rep: number;
  pass: boolean;
  detail: string;
  /** How the run ended: done, asked (the agent stopped to ask the user), stopped, error or timeout. */
  ended: 'done' | 'asked' | 'stopped' | 'error' | 'timeout';
  seconds: number;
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
  /** Stop a run after this long. */
  timeoutMs?: number;
  /** Tokens before the agent asks whether to go on (the app's own limit by default). */
  runBudget?: number;
  /** Leave the folder behind, to look at what the agent did. */
  keep?: boolean;
}

function lay(dir: string, files: Record<string, string>) {
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), body);
  }

  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=eval', '-c', 'user.email=eval@example.com', ...args], { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
}

/** The agent as the app builds it for code mode, over the run's folder. */
function createCodeAgent(task: EvalTask, options: RunOptions, run: { dir: string; spill: string; meter: Meter }) {
  const { dir, spill, meter } = run;
  const sandbox = new SandboxManager();
  const settings = () => ({ enabled: true, network: false });
  const rootOf = () => dir;
  const search = new SearchService();
  const lsp = new LspService({ spawn: (cwd, command) => sandbox.spawn({ command, cwd, env: scrubbedEnv(), interactive: true }, cwd, settings()) });
  const windowOf = (id: string) => options.facts?.contextLimit(id) ?? contextLimit(id);
  // Matched on the model's real window: a task that shrinks the window to force summaries must not turn every model into `local`.
  const profile = options.profile ?? profileFor(modelInfo(options.model, windowOf(options.model)));
  const svc = new AgentService({
    // The profile asked for is the run's model's; a helper's own model is tuned as the app would tune it.
    profileFor: (id, window) => (id === options.model ? profile : profileFor(modelInfo(id, window))),
    helperModels: () => options.helperModels ?? {},
    ...(options.facts ? { seesImages: options.facts.seesImages, takesImagesInToolResults: options.facts.takesImagesInToolResults } : {}),
    resolveModel: options.resolveModel,
    callbacks: [meter],
    tools: () => [
      ...shellTools({ networkApprovals: { isAllowed: () => false }, sandboxManager: sandbox, getSandboxSettings: settings, rootOf }),
      ...editTools(),
      ...searchTools(search),
      ...lspTools(lsp, search),
      ...gitTools(),
      ...gitWriteTools(),
      ...checkTools({ sandboxManager: sandbox, getSandboxSettings: settings, rootOf }),
      ...askTools(),
      ...toolGroupTools()
    ],
    diagnostics: { sandboxManager: sandbox, getSandboxSettings: settings },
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

function recordToolEnd(result: RunResult, e: Extract<AgentEvent, { type: 'tool_end' }>) {
  if (e.error) {
    result.toolErrors++;
  }

  if (e.output.includes('You have made this exact call')) {
    result.loopWarnings++;
  }

  if (e.output.startsWith('Refused:')) {
    result.loopRefusals++;
  }
}

/** Counts what one event of the run says about its cost and how it ended. */
function recordEvent(result: RunResult, e: AgentEvent) {
  if (e.type === 'tool_start') {
    result.toolCalls++;
    result.tools[e.call.name] = (result.tools[e.call.name] ?? 0) + 1;
  } else if (e.type === 'tool_end') {
    recordToolEnd(result, e);
  } else if (e.type === 'compacted') {
    result.compactions++;
  } else if (e.type === 'usage') {
    result.peakInput = Math.max(result.peakInput, e.input);
  } else if (e.type === 'ask' || e.type === 'interrupt') {
    result.ended = 'asked';
  } else if (e.type === 'error') {
    result.ended = 'error';
    result.error = e.message.slice(0, 300);
  } else if (e.type === 'run_end' && e.reason === 'stopped') {
    result.ended = 'stopped';
  }
}

export async function runTask(task: EvalTask, options: RunOptions): Promise<RunResult> {
  const dir = mkdtempSync(join(tmpdir(), `pengy-eval-${task.id}-`));
  const spill = mkdtempSync(join(tmpdir(), 'pengy-eval-spill-'));
  lay(dir, task.files);
  const helperIds = HELPER_ROLES.map((role) => options.helperModels?.[role]).filter((id): id is string => !!id);
  const meter = new Meter([...new Set([options.model, ...helperIds])]);
  const { svc, lsp, profile } = createCodeAgent(task, options, { dir, spill, meter });

  const result = blankResult(task, options, profile.id);
  let answer = '';
  const emit = (e: AgentEvent) => {
    if (e.type === 'token' && !e.ns.length) {
      answer += e.text;
    } else {
      recordEvent(result, e);
    }
  };

  const t0 = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const run = svc.send(
      {
        threadId: `eval-${task.id}-${result.rep}`,
        workspace: dir,
        model: options.model,
        permission: 'auto',
        mode: 'code',
        sandbox: { enabled: true, network: false }
      },
      task.prompt,
      emit
    );
    const timeout = new Promise<'timeout'>((resolve) => (timer = setTimeout(() => resolve('timeout'), options.timeoutMs ?? 15 * 60_000)));
    if ((await Promise.race([run.then(() => 'ok' as const), timeout])) === 'timeout') {
      result.ended = 'timeout';
    }
  } catch (e) {
    result.ended = 'error';
    result.error = String((e as Error)?.message ?? e).slice(0, 300);
  } finally {
    clearTimeout(timer);
    lsp.dispose();
  }

  result.seconds = Math.round((Date.now() - t0) / 100) / 10;
  result.usage = meter.snapshot();
  const total = sumUsage(Object.values(result.usage));
  result.modelCalls = total.calls;
  result.inputTokens = total.input;
  result.outputTokens = total.output;
  result.cachedTokens = total.cached;
  try {
    const verdict = await task.verify(dir, answer);
    result.pass = verdict.pass && result.ended !== 'error' && result.ended !== 'timeout';
    result.detail = verdict.detail;
  } catch (e) {
    result.detail = `check failed to run: ${(e as Error).message}`;
  }

  if (options.keep) {
    result.folder = dir;
  } else {
    rmSync(dir, { recursive: true, force: true });
    rmSync(spill, { recursive: true, force: true });
  }

  return result;
}
