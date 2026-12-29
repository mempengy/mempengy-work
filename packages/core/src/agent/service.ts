import type { TurnInput } from '../workspace/remote/turns';
import { LeaseHeldError, LeaseLostError, runWithLease, type RunLeases } from '../run-leases';
import type { StructuredTool, StructuredToolInterface } from '@langchain/core/tools';
import { currentOwnerId } from '../ownership';
import { Command } from '@langchain/langgraph';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { initChatModel } from 'langchain/chat_models/universal';
import type { AskAnswer, Decision, RunOptions, ToolCall } from '@mempengy/shared/events';
import type { EditDecision } from 'langchain';
import { compactionNote } from './internal-messages';
import { cleanTitle, titlePrompt } from '@mempengy/shared/title';
import { pinnedRepoMap } from './prompt-context';
import { localContext } from '../workspace';
import { runInThread } from './providers/thread-context';
import { type AgentDeps, type AgentParts, type ServiceDeps } from './agent-deps';
import { blueprintFor, keyFor, personalInputs, resolveHelpers } from './agent-inputs';
import { DelegationState } from './delegation-gate';
import { HelperUsage } from './helper-usage';
import { ORCHESTRATOR_OFF } from '@mempengy/shared/ipc';
import { buildAgent, type BuiltAgent } from './agent-factory';
import { NetworkApprovals } from './network-approvals';
import { InMemoryCheckpointer, type ThreadCheckpointer } from './checkpointer';
import { seesImages, takesImagesInToolResults } from '@mempengy/shared/vision';
import { contextLimit as limitOf } from './context';
import { textOf } from './messages';
import { modelInfo, profileFor } from './profiles';
import { AsyncLocalStorageProviderSingleton } from '@langchain/core/singletons';
import { ModelStatus } from './model-status';
import { StreamNormalizer, ThreadStream, type Emit, type StreamChunk } from './stream-normalizer';
import { errorMessage } from '@mempengy/shared/errors';

export type { AgentDeps } from './agent-deps';
function streamInput(input: TurnInput) {
  switch (input.kind) {
    case 'send':
      return { messages: [{ role: 'user', content: input.content }], skillsMetadata: null };
    case 'compact':
      return { messages: [compactionNote()] };
    case 'answer':
      return new Command({ resume: { answers: input.answers } });
    case 'resume':
      return new Command({ resume: { decisions: input.decisions } });
    case 'complete':
      throw new Error('Unexpected completion.');
  }
}

export type AgentDecision = Exclude<Decision, { type: 'edit' }> | EditDecision;

/**
 * Owns one deep agent per set of inputs and runs chats on them. Building an agent is `agent-factory`'s job, turning its stream
 * into events is `StreamNormalizer`'s; this keeps the agents, the chats' saved state, and what is running.
 */
export class AgentService {
  readonly dispatch?: (options: RunOptions, input: TurnInput, emit: Emit, signal: AbortSignal) => Promise<string | null>;
  private agents = new Map<string, BuiltAgent>();
  private streams = new Map<string, ThreadStream>();
  private threadRepoMaps = new Map<string, string>(); // pinned per thread+workspace so new subfolders mid-chat never bust the prompt cache
  private aborts = new Map<string, AbortController>();
  /** Runs stopped because the machine under them went away, not because the user stopped them. */
  private lostRuns = new Set<string>();
  private leases: RunLeases | undefined;
  private checkpointer: ThreadCheckpointer;
  private deps: ServiceDeps;
  /** Which delegated edits are under way, and what helpers have used. Kept here so that a rebuilt agent knows them too. */
  private kept = { delegations: new DelegationState(), helperUsage: new HelperUsage() };
  /** Chats already told that the Build model is unavailable: once is enough. */
  private toldBuildFallback = new Set<string>();

  constructor(deps: AgentDeps = {}, dispatch?: AgentService['dispatch']) {
    this.dispatch = dispatch;
    this.checkpointer = deps.checkpointer ?? new InMemoryCheckpointer();
    this.leases = deps.leases;
    const contextOverrides = deps.contextOverrides ?? (() => ({}));
    this.deps = {
      resolveModel: deps.resolveModel ?? ((id) => initChatModel(id) as Promise<BaseLanguageModel>),
      tools: deps.tools ?? (() => []),
      externalTools: deps.externalTools ?? (async () => []),
      contextOverrides,
      contextLimit: deps.contextLimit ?? ((model) => limitOf(model, contextOverrides())),
      variantOf: deps.variantOf ?? (() => ''),
      profileFor: deps.profileFor ?? ((model, window) => profileFor(modelInfo(model, window))),
      seesImages: deps.seesImages ?? ((model) => seesImages(model)),
      takesImagesInToolResults: deps.takesImagesInToolResults ?? ((model) => takesImagesInToolResults(model)),
      helperModels: deps.helperModels ?? (() => ({})),
      orchestrator: deps.orchestrator ?? (() => ORCHESTRATOR_OFF),
      hasContainerAccess: deps.hasContainerAccess,
      spillDir: deps.spillDir,
      holdExternalTools: deps.holdExternalTools,
      allowedCommands: deps.allowedCommands,
      // Of its own when none is given, so that what it holds outlasts one build of an agent.
      networkApprovals: deps.networkApprovals ?? new NetworkApprovals(),
      isPlanning: deps.isPlanning,
      unsavedWork: deps.unsavedWork,
      outputs: deps.outputs,
      snapshots: deps.snapshots,
      diagnostics: deps.diagnostics,
      personal: deps.personal,
      runBudget: deps.runBudget,
      extension: deps.extension,
      callbacks: deps.callbacks,
      onToolOutcome: deps.onToolOutcome
    };
  }

  send(options: RunOptions, userText: string | unknown[], emit: Emit) {
    // `skillsMetadata: null` makes the library read the skills again: it otherwise keeps a chat's first list.
    return this.run(options, { kind: 'send', content: userText }, emit);
  }

  /** Continue a run that stopped at ask_user, with the user's answers (null when skipped). */
  answer(options: RunOptions, answers: AskAnswer[] | null, emit: Emit) {
    return this.run(options, { kind: 'answer', answers }, emit);
  }

  resume(options: RunOptions, decisions: AgentDecision[], emit: Emit, approvedCalls?: ToolCall[]) {
    return this.run(options, { kind: 'resume', decisions, approvedCalls }, emit);
  }

  /**
   * Summarize this thread's earlier messages now. Summarizing happens inside a model call, so this makes one tiny turn
   * with an internal note and shows none of its text; the user sees only the "summarized" divider.
   */
  compact(options: RunOptions, emit: Emit) {
    if (this.dispatch) {
      return this.run(options, { kind: 'compact' }, emit);
    }
    emit({ type: 'compacting' });
    const before = this.checkpointer.latestCheckpointId(options.threadId);
    let compacted: Parameters<Emit>[0] | undefined;
    const quiet: Emit = (e) => {
      if (e.type === 'token' || e.type === 'thought' || e.type === 'thought_end' || e.type === 'tool_start' || e.type === 'tool_end') {
        return;
      }

      if (e.type === 'compacted') {
        compacted = { ...e, checkpointId: before };

        return;
      }

      if ((e.type === 'run_end' || e.type === 'error') && compacted) {
        emit(compacted);
        compacted = undefined;
      }

      emit(e);
    };

    return this.run(options, { kind: 'compact' }, quiet);
  }

  /** A short title for a conversation, from its first message. Null if the model gives nothing usable or takes too long. */
  async title(threadId: string, model: string, user: string): Promise<string | null> {
    return cleanTitle((await this.complete(threadId, model, titlePrompt(user), 20_000)) ?? '');
  }

  /** One reply to a prompt, outside the chat's history. Null if the model gives nothing or takes too long. */
  async complete(threadId: string, model: string, prompt: string, timeoutMs: number): Promise<string | null> {
    try {
      if (this.dispatch) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let result: string | null = null;
        try {
          await this.holdingLease(
            threadId,
            () => undefined,
            controller,
            async () => {
              result = await this.dispatch!({ threadId, model, workspace: '' }, { kind: 'complete', prompt, timeoutMs }, () => undefined, controller.signal);
            }
          );
          return result;
        } finally {
          clearTimeout(timer);
        }
      }
      const resolved = await this.deps.resolveModel(model, '');
      const out = await runInThread(threadId, () => resolved.invoke(prompt, { tags: ['nostream'], signal: AbortSignal.timeout(timeoutMs) }));

      return textOf((out as { content?: unknown }).content).trim() || null;
    } catch {
      return null;
    }
  }

  stop(threadId: string) {
    this.aborts.get(threadId)?.abort();
  }

  /** Ends a run because the machine under it went away (its computer dropped). It reads as cut off, and can be resumed. */
  stopLost(threadId: string) {
    if (this.aborts.has(threadId)) {
      this.lostRuns.add(threadId);
      this.stop(threadId);
    }
  }

  /** Drop cached agents so the next run rebuilds with fresh credentials or settings. */
  invalidate() {
    this.agents.clear();
    this.threadRepoMaps.clear();
  }

  // ---- a chat's saved state ----

  /** Latest root checkpoint id saved for a thread, or null if none exist yet. */
  latestCheckpointId(threadId: string): string | null {
    return this.checkpointer.latestCheckpointId(threadId);
  }

  /** Remove a thread's saved graph state. */
  async forget(threadId: string) {
    this.resetThread(threadId);
    await this.checkpointer.deleteThread(threadId);
  }

  /** Rewind a thread's saved graph state to the given checkpoint (or clear it when null). */
  async rewindTo(threadId: string, checkpointId: string | null) {
    this.resetThread(threadId);
    await this.checkpointer.truncateTo(threadId, checkpointId);
  }

  /** Copy a thread's saved graph state into a new thread, optionally truncated at a checkpoint. */
  forkThread(fromThreadId: string, toThreadId: string, upToCheckpointId?: string | null) {
    return this.checkpointer.copyThread(fromThreadId, toThreadId, upToCheckpointId);
  }

  /** Walk back past any trailing manual-compaction turns to find the pre-compaction checkpoint. */
  checkpointBeforeCompact(threadId: string): Promise<string | null> {
    return this.checkpointer.checkpointBeforeCompact
      ? this.checkpointer.checkpointBeforeCompact(threadId)
      : Promise.resolve(this.checkpointer.latestCheckpointId(threadId));
  }

  /** Clear per-thread in-memory tracking so a rewound run replays cleanly. */
  resetThread(threadId: string) {
    this.streams.delete(threadId);
    for (const key of this.threadRepoMaps.keys()) {
      if (key.startsWith(`${threadId}\0`)) {
        this.threadRepoMaps.delete(key);
      }
    }
  }

  // ---- building and running ----

  private async agentFor(options: RunOptions, compactNow: boolean): Promise<BuiltAgent & Pick<AgentParts, 'buildFallback'>> {
    const limit = this.deps.contextLimit(options.model);
    const externalTools = await this.deps.externalTools().catch(() => [] as StructuredToolInterface[]);
    const map = options.mode === 'code' ? await pinnedRepoMap(this.threadRepoMaps, options, this.deps.context ?? localContext) : '';
    const { instructions, skillSources } = await personalInputs(this.deps, options, map);
    const { chosen, helpers, hasBuilder, buildFallback } = await resolveHelpers(this.deps, limit, options);
    const parts: AgentParts = {
      limit,
      permission: options.permission ?? 'ask',
      mode: options.mode ?? 'work',
      sandbox: options.sandbox ?? { enabled: true, network: false },
      compactNow,
      tools: this.deps.tools() as StructuredTool[],
      externalTools: externalTools as StructuredTool[],
      instructions,
      skillSources,
      chosen,
      helpers,
      hasBuilder
    };
    // A built agent holds its owner's credentials and connectors, so no two users ever share one.
    const key = `${currentOwnerId()}\u0000${keyFor(this.deps, options, parts)}`;
    let built = this.agents.get(key);
    if (!built) {
      const model = await this.deps.resolveModel(options.model, options.isOrchestrated ? '' : undefined);
      built = buildAgent(blueprintFor(this.deps, options, parts, { model, checkpointer: this.checkpointer, kept: this.kept }));
      this.agents.set(key, built);
    }

    return { ...built, buildFallback };
  }

  /** What the chat's stream remembers. After a restart, a copy or a rewind it is read back from the saved chat. */
  private async threadStream(threadId: string, agent: BuiltAgent['agent']): Promise<ThreadStream> {
    let stream = this.streams.get(threadId);
    if (!stream) {
      const saved = await agent.getState({ configurable: { thread_id: threadId } });
      this.streams.set(threadId, (stream = new ThreadStream((saved.values as { messages?: unknown[] } | undefined)?.messages)));
    }

    return stream;
  }

  /**
   * A chat's run. It may be started from inside another chat's tool call (one that starts another chat's agent), and
   * LangGraph hands the caller's config to anything started inside it: the other chat's whole run came out namespaced as the tool's
   * sub-agent, which no transcript draws, and its checkpoints nested under the caller's. So it starts with no ambient context.
   */
  private run(options: RunOptions, input: TurnInput, emit: Emit) {
    const controller = new AbortController();

    return AsyncLocalStorageProviderSingleton.getInstance().run(undefined, () =>
      runInThread(
        options.threadId,
        () => this.holdingLease(options.threadId, emit, controller, () => this.runDetached(options, input, emit, controller)),
        controller.signal
      )
    );
  }

  /**
   * Runs `work` as the one run of the chat: it takes the chat's lease first and keeps it renewed, every write `work` makes carries the
   * lease's epoch, and if the lease is lost (another server took the chat) the run is stopped and ends as cut off.
   */
  private async holdingLease(threadId: string, emit: Emit, controller: AbortController, work: () => Promise<void>): Promise<void> {
    if (!this.leases) {
      return work();
    }

    let held;
    try {
      held = await this.leases.hold(threadId, () => {
        this.lostRuns.add(threadId);
        controller.abort();
      });
    } catch (e) {
      if (e instanceof LeaseHeldError) {
        return emit({ type: 'error', message: e.message });
      }

      throw e;
    }

    try {
      await runWithLease(held, work);
    } finally {
      await held.release();
    }
  }

  /** A run ended by a throw: stopped (by the user, or cut off when the chat was taken or the computer went away), or failed. */
  private endFailed(threadId: string, error: unknown, isAborted: boolean, emit: Emit) {
    const isLost = this.lostRuns.delete(threadId) || error instanceof LeaseLostError;
    if (isAborted || error instanceof LeaseLostError) {
      emit({ type: 'run_end', threadId, reason: 'stopped', ...(isLost ? { cause: 'lost' as const } : {}) });
    } else {
      emit({ type: 'error', message: errorMessage(error) });
    }
  }

  private async runDetached(options: RunOptions, input: TurnInput, emit: Emit, ac: AbortController) {
    this.aborts.set(options.threadId, ac);
    if (this.dispatch) {
      try {
        await this.dispatch(options, input, emit, ac.signal);
      } catch (failure) {
        this.endFailed(options.threadId, failure, ac.signal.aborted, emit);
      } finally {
        if (this.aborts.get(options.threadId) === ac) {
          this.aborts.delete(options.threadId);
        }
      }
      return;
    }

    const compactNow = input.kind === 'compact';
    emit({ type: 'run_start', threadId: options.threadId });
    const release = this.deps.holdExternalTools?.();
    try {
      const { agent, limit, buildFallback } = await this.agentFor(options, compactNow);
      if (buildFallback && !this.toldBuildFallback.has(options.threadId)) {
        this.toldBuildFallback.add(options.threadId);
        emit({ type: 'build_fallback', ...buildFallback });
      }

      const normalizer = new StreamNormalizer({
        limit,
        limitOf: this.deps.contextLimit,
        thread: await this.threadStream(options.threadId, agent),
        streamedText: options.role?.streamedText,
        emit,
        onToolOutcome: this.deps.onToolOutcome,
        onCompacted: (summary) => {
          if (compactNow) {
            emit({ type: 'usage', input: Math.ceil((summary?.length ?? 0) / 4), limit });
          }
        }
      });
      const stream = await agent.stream(streamInput(input) as Parameters<typeof agent.stream>[0], {
        configurable: {
          thread_id: options.threadId,
          workspace: options.workspace,
          folders: options.folders ?? [],
          readOnlyFolders: !!options.readOnlyFolders,
          model: options.model,
          vision: this.deps.seesImages(options.model),
          steer: options.steer
        },
        streamMode: ['messages', 'updates', 'tasks', 'custom'],
        subgraphs: true,
        signal: ac.signal,
        callbacks: [...(this.deps.callbacks ?? []), new ModelStatus(emit)]
      });
      for await (const chunk of stream as AsyncIterable<StreamChunk>) {
        normalizer.accept(chunk);
      }

      normalizer.releaseText();

      emit({ type: 'run_end', threadId: options.threadId, reason: normalizer.interrupted ? 'interrupted' : 'done' });
    } catch (e) {
      this.endFailed(options.threadId, e, ac.signal.aborted, emit);
    } finally {
      release?.();
      // A queued message can start the next run as this one ends: only clear our own controller.
      if (this.aborts.get(options.threadId) === ac) {
        this.aborts.delete(options.threadId);
      }
    }
  }
}
