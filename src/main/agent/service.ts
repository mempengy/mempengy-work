import type { StructuredTool, StructuredToolInterface } from '@langchain/core/tools';
import { Command } from '@langchain/langgraph';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { initChatModel } from 'langchain/chat_models/universal';
import type { AskAnswer, Decision, RunOptions } from '../../shared/events';
import { compactionNote } from './internal-messages';
import { cleanTitle, titlePrompt } from '../../shared/title';
import { profileBlock } from '../instructions';
import { pinnedRepoMap, promptContext } from './prompt-context';
import { runInThread } from './providers/thread-context';
import { type AgentDeps, HELPER_ROLES, type AgentParts, memoryDatabase, roleKey, type PassedThroughDeps } from './agent-deps';
import { agentKey } from './agent-key';
import { buildAgent, modelIdsFor, type AgentBlueprint, type BuiltAgent } from './agent-factory';
import { NetworkApprovals } from './network-approvals';
import { SqliteSaver, type ThreadCheckpointer } from './checkpointer';
import { seesImages, takesImagesInToolResults } from '../../shared/vision';
import { contextLimit as limitOf } from './context';
import { textOf } from './messages';
import { modelInfo, profileFor } from './profiles';
import { AsyncLocalStorageProviderSingleton } from '@langchain/core/singletons';
import { ModelStatus } from './model-status';
import { StreamNormalizer, ThreadStream, type Emit, type StreamChunk } from './stream-normalizer';
import { errorMessage } from '../../shared/errors';

export type { AgentDeps } from './agent-deps';

/**
 * Owns one deep agent per set of inputs and runs chats on them. Building an agent is `agent-factory`'s job, turning its stream
 * into events is `StreamNormalizer`'s; this keeps the agents, the chats' saved state, and what is running.
 */
export class AgentService {
  private agents = new Map<string, BuiltAgent>();
  private streams = new Map<string, ThreadStream>();
  private threadRepoMaps = new Map<string, string>(); // pinned per thread+workspace so new subfolders mid-chat never bust the prompt cache
  private aborts = new Map<string, AbortController>();
  private checkpointer: ThreadCheckpointer;
  private deps: Required<
    Pick<
      AgentDeps,
      | 'resolveModel'
      | 'tools'
      | 'externalTools'
      | 'contextOverrides'
      | 'contextLimit'
      | 'variantOf'
      | 'helperModels'
      | 'seesImages'
      | 'takesImagesInToolResults'
      | 'profileFor'
    >
  > &
    PassedThroughDeps;

  constructor(deps: AgentDeps = {}) {
    this.checkpointer = deps.checkpointer ?? new SqliteSaver(memoryDatabase());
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
      spillDir: deps.spillDir,
      holdExternalTools: deps.holdExternalTools,
      allowedCommands: deps.allowedCommands,
      // Of its own when none is given, so that what it holds outlasts one build of an agent.
      networkApprovals: deps.networkApprovals ?? new NetworkApprovals(),
      computerAccess: deps.computerAccess,
      isPlanning: deps.isPlanning,
      diagnostics: deps.diagnostics,
      personal: deps.personal,
      runBudget: deps.runBudget,
      extension: deps.extension,
      callbacks: deps.callbacks
    };
  }

  send(options: RunOptions, userText: string | unknown[], emit: Emit) {
    // `skillsMetadata: null` makes the library read the skills again: it otherwise keeps a chat's first list.
    return this.run(options, { messages: [{ role: 'user', content: userText }], skillsMetadata: null }, emit);
  }

  /** Continue a run that stopped at ask_user, with the user's answers (null when skipped). */
  answer(options: RunOptions, answers: AskAnswer[] | null, emit: Emit) {
    return this.run(options, new Command({ resume: { answers } }), emit);
  }

  resume(options: RunOptions, decisions: Decision[], emit: Emit) {
    return this.run(options, new Command({ resume: { decisions } }), emit);
  }

  /**
   * Summarize this thread's earlier messages now. Summarizing happens inside a model call, so this makes one tiny turn
   * with an internal note and shows none of its text; the user sees only the "summarized" divider.
   */
  compact(options: RunOptions, emit: Emit) {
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

    return this.run(
      options,
      {
        messages: [compactionNote()]
      },
      quiet,
      true
    );
  }

  /** A short title for a conversation, from its first message. Null if the model gives nothing usable or takes too long. */
  async title(threadId: string, model: string, user: string): Promise<string | null> {
    return cleanTitle((await this.complete(threadId, model, titlePrompt(user), 20_000)) ?? '');
  }

  /** One reply to a prompt, outside the chat's history. Null if the model gives nothing or takes too long. */
  async complete(threadId: string, model: string, prompt: string, timeoutMs: number): Promise<string | null> {
    try {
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

  private async agentFor(options: RunOptions, compactNow: boolean): Promise<BuiltAgent> {
    const limit = this.deps.contextLimit(options.model);
    const externalTools = await this.deps.externalTools().catch(() => [] as StructuredToolInterface[]);
    // Instructions and skills are part of what the agent is built from: when they change, so does the key.
    const memory = this.deps.personal?.memory?.() ?? '';
    const profile = this.deps.personal?.profile ? profileBlock(this.deps.personal.profile()) : '';
    const map = options.mode === 'code' ? await pinnedRepoMap(this.threadRepoMaps, options) : '';
    const instructions = promptContext(options, { profile, standing: this.deps.personal?.instructions() ?? '', map, memory });
    const skillSources = this.deps.personal?.skillSources(options.workspace) ?? [];
    const { chosen, helpers } = await this.helpersFor(limit);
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
      helpers
    };
    const key = this.keyFor(options, parts);
    let built = this.agents.get(key);
    if (!built) {
      built = buildAgent(this.blueprintFor(options, parts, await this.deps.resolveModel(options.model)));
      this.agents.set(key, built);
    }

    return built;
  }

  /** Helper models: each is used only while it can be built. Summaries also need a window at least as big as the chat's, since they read all of it. */
  private async helpersFor(limit: number): Promise<Pick<AgentParts, 'chosen' | 'helpers'>> {
    const chosen = this.deps.helperModels();
    const helpers: AgentParts['helpers'] = {};
    for (const role of HELPER_ROLES) {
      const id = chosen[role];
      if (!id || (role === 'quick' && this.deps.contextLimit(id) < limit)) {
        continue;
      }

      try {
        helpers[role] = await this.deps.resolveModel(id, '');
      } catch {
        // No key or unknown provider: that helper does its work on the chat's model.
      }
    }

    return { chosen, helpers };
  }

  private keyFor(options: RunOptions, parts: AgentParts): string {
    const { limit, permission, mode, sandbox, compactNow, instructions, skillSources, chosen, helpers } = parts;

    return agentKey({
      workspace: options.workspace,
      folders: options.folders,
      readOnlyFolders: options.readOnlyFolders,
      model: options.model,
      helpers: HELPER_ROLES.map((role) => (helpers[role] ? `${chosen[role]}@${this.deps.contextLimit(chosen[role]!)}` : '')),
      variant: this.deps.variantOf(options.model),
      vision: this.deps.seesImages(options.model),
      contextLimit: limit,
      permission,
      mode,
      sandbox,
      tools: parts.tools.map((tool) => tool.name),
      externalTools: parts.externalTools.map((tool) => tool.name as string),
      compactNow,
      instructions,
      skillSources,
      role: roleKey(options)
    });
  }

  private blueprintFor(options: RunOptions, parts: AgentParts, model: BaseLanguageModel): AgentBlueprint {
    const { limit, chosen, helpers } = parts;
    const helperProfile = (role: 'explore' | 'research') =>
      helpers[role] ? this.deps.profileFor(chosen[role]!, this.deps.contextLimit(chosen[role]!)) : undefined;
    const helperLimit = (role: 'explore' | 'research') => (helpers[role] ? this.deps.contextLimit(chosen[role]!) : undefined);

    return {
      workspace: options.workspace,
      folders: options.folders,
      readOnlyFolders: options.readOnlyFolders,
      role: options.role,
      personaName: this.deps.personal?.profile?.().personaName,
      model,
      helpers,
      // Which profile applies follows from the model and its window, both of which are in the key.
      profile: this.deps.profileFor(options.model, limit),
      helperProfiles: { explore: helperProfile('explore'), research: helperProfile('research') },
      helperLimits: { explore: helperLimit('explore'), research: helperLimit('research') },
      modelIds: modelIdsFor(options.model, chosen, helpers),
      images: { vision: this.deps.seesImages(options.model), inToolResults: this.deps.takesImagesInToolResults(options.model) },
      permission: parts.permission,
      mode: parts.mode,
      sandbox: parts.sandbox,
      contextLimit: limit,
      compactNow: parts.compactNow,
      tools: parts.tools,
      externalTools: parts.externalTools,
      allowedCommands: this.deps.allowedCommands,
      networkApprovals: this.deps.networkApprovals,
      computerAccess: this.deps.computerAccess,
      isPlanning: this.deps.isPlanning,
      diagnostics: this.deps.diagnostics,
      instructions: parts.instructions,
      skillSources: parts.skillSources,
      checkpointer: this.checkpointer,
      spillDir: this.deps.spillDir,
      runBudget: this.deps.runBudget,
      extension: this.deps.extension,
      skillDirs: this.deps.personal
    };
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
  private run(options: RunOptions, input: unknown, emit: Emit, compactNow = false) {
    return AsyncLocalStorageProviderSingleton.getInstance().run(undefined, () =>
      runInThread(options.threadId, () => this.runDetached(options, input, emit, compactNow))
    );
  }

  private async runDetached(options: RunOptions, input: unknown, emit: Emit, compactNow: boolean) {
    const ac = new AbortController();
    this.aborts.set(options.threadId, ac);
    emit({ type: 'run_start', threadId: options.threadId });
    const release = this.deps.holdExternalTools?.();
    try {
      const { agent, limit } = await this.agentFor(options, compactNow);
      const normalizer = new StreamNormalizer({
        limit,
        limitOf: this.deps.contextLimit,
        thread: await this.threadStream(options.threadId, agent),
        streamedText: options.role?.streamedText,
        emit,
        onCompacted: (summary) => {
          if (compactNow) {
            emit({ type: 'usage', input: Math.ceil((summary?.length ?? 0) / 4), limit });
          }
        }
      });
      const stream = await agent.stream(input as Parameters<typeof agent.stream>[0], {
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
      if (ac.signal.aborted) {
        emit({ type: 'run_end', threadId: options.threadId, reason: 'stopped' });
      } else {
        emit({ type: 'error', message: errorMessage(e) });
      }
    } finally {
      release?.();
      // A queued message can start the next run as this one ends: only clear our own controller.
      if (this.aborts.get(options.threadId) === ac) {
        this.aborts.delete(options.threadId);
      }
    }
  }
}
