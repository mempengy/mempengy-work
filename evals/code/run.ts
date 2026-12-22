/**
 * Runs one task on the real code agent (the same AgentService, tools and middleware the app uses) in a throwaway git folder, and
 * records what it cost and whether the result passes the task's own check. The model is the only thing swapped in.
 */
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { ChatGeneration, LLMResult } from '@langchain/core/outputs';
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
}

export interface RunOptions {
  model: string;
  resolveModel: (id: string) => Promise<BaseLanguageModel> | BaseLanguageModel;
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

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  input_token_details?: { cache_read?: number };
}

/** Adds up what every model call of the run used, sub-agents included. */
export class Meter extends BaseCallbackHandler {
  name = 'eval-meter';
  calls = 0;
  input = 0;
  output = 0;
  cached = 0;
  handleLLMEnd(out: LLMResult) {
    this.calls++;
    for (const g of out.generations.flat() as Partial<ChatGeneration>[]) {
      const u = (g.message as { usage_metadata?: Usage } | undefined)?.usage_metadata;
      if (!u) {
        continue;
      }

      this.input += u.input_tokens ?? 0;
      this.output += u.output_tokens ?? 0;
      this.cached += u.input_token_details?.cache_read ?? 0;
    }
  }
}

function lay(dir: string, files: Record<string, string>) {
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), body);
  }

  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=eval', '-c', 'user.email=eval@example.com', ...a], { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
}

export async function runTask(task: EvalTask, o: RunOptions): Promise<RunResult> {
  const dir = mkdtempSync(join(tmpdir(), `pengy-eval-${task.id}-`));
  const spill = mkdtempSync(join(tmpdir(), 'pengy-eval-spill-'));
  lay(dir, task.files);
  const meter = new Meter();
  const sandbox = new SandboxManager();
  const settings = () => ({ enabled: true, network: false });
  const rootOf = () => dir;
  const search = new SearchService();
  const lsp = new LspService({ spawn: (cwd, command) => sandbox.spawn({ command, cwd, env: scrubbedEnv(), interactive: true }, cwd, settings()) });
  const windowOf = (id: string) => o.facts?.contextLimit(id) ?? contextLimit(id);
  // Matched on the model's real window: a task that shrinks the window to force summaries must not turn every model into `local`.
  const profile = o.profile ?? profileFor(modelInfo(o.model, windowOf(o.model)));
  const svc = new AgentService({
    profileFor: () => profile,
    ...(o.facts ? { seesImages: o.facts.seesImages, takesImagesInToolResults: o.facts.takesImagesInToolResults } : {}),
    resolveModel: o.resolveModel,
    callbacks: [meter],
    tools: () => [
      ...shellTools({ sandboxManager: sandbox, getSandboxSettings: settings, rootOf }),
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
    contextLimit: (id) => (id === o.model && task.contextLimit ? task.contextLimit : windowOf(id)),
    spillDir: spill,
    runBudget: o.runBudget
  });

  const r: RunResult = {
    task: task.id,
    model: o.model,
    profile: profile.id,
    rep: o.rep ?? 0,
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
  let answer = '';
  const emit = (e: AgentEvent) => {
    if (e.type === 'token' && !e.ns.length) {
      answer += e.text;
    } else if (e.type === 'tool_start') {
      r.toolCalls++;
      r.tools[e.call.name] = (r.tools[e.call.name] ?? 0) + 1;
    } else if (e.type === 'tool_end') {
      if (e.error) {
        r.toolErrors++;
      }

      if (e.output.includes('You have made this exact call')) {
        r.loopWarnings++;
      }

      if (e.output.startsWith('Refused:')) {
        r.loopRefusals++;
      }
    } else if (e.type === 'compacted') {
      r.compactions++;
    } else if (e.type === 'usage') {
      r.peakInput = Math.max(r.peakInput, e.input);
    } else if (e.type === 'ask' || e.type === 'interrupt') {
      r.ended = 'asked';
    } else if (e.type === 'error') {
      r.ended = 'error';
      r.error = e.message.slice(0, 300);
    } else if (e.type === 'run_end' && e.reason === 'stopped') {
      r.ended = 'stopped';
    }
  };

  const t0 = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const run = svc.send(
      { threadId: `eval-${task.id}-${r.rep}`, workspace: dir, model: o.model, permission: 'auto', mode: 'code', sandbox: { enabled: true, network: false } },
      task.prompt,
      emit
    );
    const timeout = new Promise<'timeout'>((res) => (timer = setTimeout(() => res('timeout'), o.timeoutMs ?? 15 * 60_000)));
    if ((await Promise.race([run.then(() => 'ok' as const), timeout])) === 'timeout') {
      r.ended = 'timeout';
    }
  } catch (e) {
    r.ended = 'error';
    r.error = String((e as Error)?.message ?? e).slice(0, 300);
  } finally {
    clearTimeout(timer);
    lsp.dispose();
  }

  r.seconds = Math.round((Date.now() - t0) / 100) / 10;
  r.modelCalls = meter.calls;
  r.inputTokens = meter.input;
  r.outputTokens = meter.output;
  r.cachedTokens = meter.cached;
  try {
    const v = await task.verify(dir, answer);
    r.pass = v.pass && r.ended !== 'error' && r.ended !== 'timeout';
    r.detail = v.detail;
  } catch (e) {
    r.detail = `check failed to run: ${(e as Error).message}`;
  }

  if (!o.keep) {
    rmSync(dir, { recursive: true, force: true });
    rmSync(spill, { recursive: true, force: true });
  }

  return r;
}
