import { storageRegistry } from '../storage';
/**
 * Runs a single non-interactive agent task against a workspace folder using the same AgentService, tools, profiles,
 * and non-window contrib features as the desktop app.
 */
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '../agent/service';
import { contextLimit } from '../agent/context';
import { modelInfo, profileFor, type ModelProfile } from '../agent/profiles';
import { toolGroupTools } from '../agent/tool-groups';
import { checkTools } from '../agent/tools/check-tools';
import { documentTools } from '../agent/tools/doc-tools';
import { editTools } from '../agent/tools/edit-tools';
import { instructionTools } from '../agent/tools/instruction-tools';
import { searchTools } from '../agent/tools/search-tools';
import { shellTools } from '../agent/tools/shell-tools';
import { createFeatureHost } from '../contrib-host/host';
import type { MainFeature } from '../contrib-host/types';
import { SandboxManager, scrubbedEnv } from '../sandbox';
import { SearchService } from '../search';
import { localSearch } from '../workspace';
import type { AgentEvent, PermissionMode, SandboxConfig, ThreadMode } from '@mempengy/shared/events';
import { HELPER_ROLES, type HelperModels } from '@mempengy/shared/ipc/settings';
import { Meter, sumUsage, type ModelUsage } from './meter';
import type { HeadlessModels } from './models';

export const HEADLESS_SCHEMA_VERSION = 1;
export const DEFAULT_SHUTDOWN_GRACE_MS = 5_000;

export const HEADLESS_PROMPT_NOTE =
  'You are running in non-interactive headless mode. There is no user available to answer questions or confirm routine steps. Complete the task autonomously using your tools, make reasonable assumptions where details are unspecified, and state any important assumptions in your final response.';

export type HeadlessEnded = 'done' | 'error' | 'timeout' | 'stopped' | 'budget' | 'asked' | 'interrupted';

export interface HeadlessRunOptions {
  /** Every main feature of this app; the headless run keeps the ones that need no window. */
  mainFeatures: readonly MainFeature[];
  workspace: string;
  prompt: string;
  model: string;
  resolveModel: (id: string) => Promise<BaseLanguageModel> | BaseLanguageModel;
  facts?: Pick<HeadlessModels, 'contextLimit' | 'seesImages' | 'takesImagesInToolResults'>;
  helperModels?: Partial<HelperModels>;
  profile?: ModelProfile;
  mode?: ThreadMode;
  permission?: PermissionMode;
  sandbox?: SandboxConfig;
  /** Token ceiling before stopping. Default is 0 (unlimited). */
  runBudget?: number;
  /** Wall-clock timeout in milliseconds. Undefined means no timeout. */
  timeoutMs?: number;
  /** External abort signal (e.g. SIGINT/SIGTERM). */
  signal?: AbortSignal;
  /** Graceful shutdown wait after stop() is triggered. */
  shutdownGraceMs?: number;
  threadId?: string;
  /** Called synchronously for every emitted AgentEvent during the run. */
  onEvent?: (event: AgentEvent) => void;
}

export interface HeadlessRunStats {
  toolCalls: number;
  toolErrors: number;
  tools: Record<string, number>;
  compactions: number;
  loopWarnings: number;
  loopRefusals: number;
}

export interface HeadlessRunResult {
  schemaVersion: number;
  ended: HeadlessEnded;
  exitCode: number;
  workspace: string;
  model: string;
  profile: string;
  mode: ThreadMode;
  permission: PermissionMode;
  sandbox: SandboxConfig;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  usage: {
    total: ModelUsage;
    byModel: Record<string, ModelUsage>;
    peakInputTokens: number;
  };
  stats: HeadlessRunStats;
  error: string | null;
  /** Final top-level assistant text response. */
  response: string;
}

export function exitCodeForOutcome(ended: HeadlessEnded, signalName?: 'SIGINT' | 'SIGTERM'): number {
  if (signalName === 'SIGINT') {
    return 130;
  }

  if (signalName === 'SIGTERM') {
    return 143;
  }

  switch (ended) {
    case 'done':
      return 0;
    case 'budget':
    case 'asked':
    case 'interrupted':
      return 3;
    case 'timeout':
      return 124;
    case 'error':
    case 'stopped':
    default:
      return 1;
  }
}

interface LiveState {
  ended: HeadlessEnded;
  error: string | null;
  stats: HeadlessRunStats;
  peakInputTokens: number;
  response: string;
  acceptEvents: boolean;
}

function recordEvent(state: LiveState, event: AgentEvent): void {
  if (!state.acceptEvents) {
    return;
  }

  if (event.type === 'tool_start') {
    if (event.ns.length === 0) {
      state.response = '';
    }

    state.stats.toolCalls++;
    state.stats.tools[event.call.name] = (state.stats.tools[event.call.name] ?? 0) + 1;
  } else if (event.type === 'tool_end') {
    if (event.error) {
      state.stats.toolErrors++;
    }

    if (event.output.includes('You have made this exact call')) {
      state.stats.loopWarnings++;
    }

    if (event.output.startsWith('Refused:')) {
      state.stats.loopRefusals++;
    }
  } else if (event.type === 'token' && event.ns.length === 0) {
    state.response += event.text;
  } else if (event.type === 'compacted') {
    state.stats.compactions++;
  } else if (event.type === 'usage') {
    state.peakInputTokens = Math.max(state.peakInputTokens, event.input);
  } else if (event.type === 'ask') {
    const isBudget = event.questions.some((question) => question.header === 'Token limit');
    state.ended = isBudget ? 'budget' : 'asked';
  } else if (event.type === 'interrupt') {
    state.ended = 'interrupted';
  } else if (event.type === 'error') {
    state.ended = 'error';
    state.error = event.message.slice(0, 500);
  } else if (event.type === 'run_end' && event.reason === 'stopped' && state.ended === 'done') {
    state.ended = 'stopped';
  }
}

interface SettledOutcome {
  timedOut: boolean;
  aborted: boolean;
  settled: boolean;
  failed: boolean;
  error?: unknown;
}

async function settleWithLimits(
  runPromise: Promise<unknown>,
  stop: () => void,
  timeoutMs: number | undefined,
  signal: AbortSignal | undefined,
  shutdownGraceMs: number
): Promise<SettledOutcome> {
  let timeoutTimer: NodeJS.Timeout | undefined;
  let graceTimer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;

  const settlement = runPromise.then(
    () => ({ kind: 'settled' as const }),
    (error: unknown) => ({ kind: 'rejected' as const, error })
  );

  const racers: Promise<{ kind: 'settled' | 'rejected' | 'timeout' | 'aborted'; error?: unknown }>[] = [settlement];

  if (timeoutMs !== undefined && timeoutMs > 0) {
    racers.push(new Promise((resolve) => (timeoutTimer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs))));
  }

  if (signal) {
    if (signal.aborted) {
      racers.push(Promise.resolve({ kind: 'aborted' }));
    } else {
      racers.push(
        new Promise((resolve) => {
          onAbort = () => resolve({ kind: 'aborted' });
          signal.addEventListener('abort', onAbort, { once: true });
        })
      );
    }
  }

  const first = await Promise.race(racers);
  if (timeoutTimer) {
    clearTimeout(timeoutTimer);
  }

  if (signal && onAbort) {
    signal.removeEventListener('abort', onAbort);
  }

  if (first.kind === 'settled' || first.kind === 'rejected') {
    return {
      timedOut: false,
      aborted: false,
      settled: true,
      failed: first.kind === 'rejected',
      ...(first.kind === 'rejected' ? { error: first.error } : {})
    };
  }

  stop();
  const afterStop = await Promise.race([
    settlement,
    new Promise<{ kind: 'shutdown-timeout' }>((resolve) => (graceTimer = setTimeout(() => resolve({ kind: 'shutdown-timeout' }), shutdownGraceMs)))
  ]);
  if (graceTimer) {
    clearTimeout(graceTimer);
  }

  return {
    timedOut: first.kind === 'timeout',
    aborted: first.kind === 'aborted',
    settled: afterStop.kind !== 'shutdown-timeout',
    failed: afterStop.kind === 'rejected',
    ...(afterStop.kind === 'rejected' ? { error: afterStop.error } : {})
  };
}

/** Runs one headless task against `options.workspace` and returns a structured result summary. */
export async function runHeadless(options: HeadlessRunOptions): Promise<HeadlessRunResult> {
  const mode: ThreadMode = options.mode ?? 'code';
  const permission: PermissionMode = options.permission ?? 'auto';
  const sandboxConfig: SandboxConfig = options.sandbox ?? { enabled: false, network: false };
  const runBudget = options.runBudget && options.runBudget > 0 ? options.runBudget : 0;
  const shutdownGraceMs = options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
  const threadId = options.threadId ?? `headless-${randomUUID()}`;

  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();

  const tempRoot = mkdtempSync(join(tmpdir(), 'mempengy-headless-'));
  const spillDir = join(tempRoot, 'spill');
  const helperIds = HELPER_ROLES.map((role) => options.helperModels?.[role]).filter((id): id is string => !!id);
  const meter = new Meter([...new Set([options.model, ...helperIds])]);

  const sandbox = new SandboxManager();
  const getSandboxSettings = () => ({ enabled: sandboxConfig.enabled, network: sandboxConfig.network });
  const rootOf = () => options.workspace;
  const search = new SearchService();

  const headlessFeatures = options.mainFeatures.filter(
    (feature) => !feature.manifest.requiresWindow && !feature.manifest.capabilities?.includes('core-stores')
  );
  const features = await createFeatureHost(headlessFeatures, {
    settingsDir: join(tempRoot, 'contrib-settings'),
    dataDir: join(tempRoot, 'contrib-data'),
    cacheDir: join(tempRoot, 'contrib-cache'),
    openDatabase: (await storageRegistry.openDatabase(undefined, { featureDir: join(tempRoot, 'contrib-db') })).openFeature,
    chat: () => undefined,
    resourceIdOf: (id) => id,
    rootOf,
    spawnIsolated: (cwd, command) => sandbox.spawn({ command, cwd, env: scrubbedEnv(), interactive: true }, cwd, { ...getSandboxSettings(), network: false }),
    astGrep: () => search.astGrep(),
    invalidateAgents: () => {},
    windowOfSender: () => undefined,
    send: () => 0
  });

  const windowOf = (id: string) => options.facts?.contextLimit(id) ?? contextLimit(id);
  const contributedProfiles = headlessFeatures.flatMap((feature) => feature.profiles ?? []);
  const profile = options.profile ?? profileFor(modelInfo(options.model, windowOf(options.model)), contributedProfiles);

  const agentService = new AgentService({
    extension: features.privileged.agentExtension,
    profileFor: (id, window) => (id === options.model ? profile : profileFor(modelInfo(id, window), contributedProfiles)),
    helperModels: () => options.helperModels ?? {},
    ...(options.facts ? { seesImages: options.facts.seesImages, takesImagesInToolResults: options.facts.takesImagesInToolResults } : {}),
    resolveModel: options.resolveModel,
    callbacks: [meter],
    tools: () => [
      ...shellTools({ networkApprovals: { isAllowed: () => false }, exec: sandbox, getSandboxSettings, rootOf }),
      ...editTools(),
      ...searchTools(localSearch(search)),
      ...checkTools({ exec: sandbox, getSandboxSettings, rootOf }),
      ...documentTools(),
      ...instructionTools(),
      ...toolGroupTools(),
      ...features.tools()
    ],
    diagnostics: { exec: sandbox, getSandboxSettings },
    contextLimit: windowOf,
    spillDir,
    runBudget
  });

  const live: LiveState = {
    ended: 'done',
    error: null,
    stats: {
      toolCalls: 0,
      toolErrors: 0,
      tools: {},
      compactions: 0,
      loopWarnings: 0,
      loopRefusals: 0
    },
    peakInputTokens: 0,
    response: '',
    acceptEvents: true
  };

  const emit = (event: AgentEvent) => {
    recordEvent(live, event);
    if (live.acceptEvents || event.type === 'run_end') {
      options.onEvent?.(event);
    }
  };

  let canCleanUp = true;
  try {
    const settled = await settleWithLimits(
      agentService.send(
        {
          threadId,
          workspace: options.workspace,
          model: options.model,
          permission,
          mode,
          sandbox: sandboxConfig,
          promptExtra: HEADLESS_PROMPT_NOTE
        },
        options.prompt,
        emit
      ),
      () => agentService.stop(threadId),
      options.timeoutMs,
      options.signal,
      shutdownGraceMs
    );

    if (settled.timedOut) {
      live.ended = 'timeout';
      live.acceptEvents = false;
      if (!settled.settled) {
        canCleanUp = false;
        live.error = `Run did not settle within ${shutdownGraceMs}ms after stop.`;
      }
    } else if (settled.aborted) {
      live.ended = 'stopped';
      live.acceptEvents = false;
      if (!settled.settled) {
        canCleanUp = false;
        live.error = `Run did not settle within ${shutdownGraceMs}ms after abort.`;
      }
    } else if (settled.failed) {
      throw settled.error;
    }
  } catch (e) {
    live.ended = 'error';
    live.error = String((e as Error)?.message ?? e).slice(0, 500);
  } finally {
    live.acceptEvents = false;
    await features.dispose();
    await sandbox.dispose();
    if (canCleanUp) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }

  const finishedAtMs = Date.now();
  const byModel = meter.snapshot();
  const total = sumUsage(Object.values(byModel));

  return {
    schemaVersion: HEADLESS_SCHEMA_VERSION,
    ended: live.ended,
    exitCode: exitCodeForOutcome(live.ended),
    workspace: options.workspace,
    model: options.model,
    profile: profile.id,
    mode,
    permission,
    sandbox: sandboxConfig,
    startedAt,
    finishedAt: new Date(finishedAtMs).toISOString(),
    durationMs: finishedAtMs - startedAtMs,
    usage: {
      total,
      byModel,
      peakInputTokens: live.peakInputTokens
    },
    stats: live.stats,
    error: live.error,
    response: live.response
  };
}
