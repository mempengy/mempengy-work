import { Command } from '@langchain/langgraph';
import type { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { initChatModel } from 'langchain/chat_models/universal';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../migrations';
import type { AskAnswer, Decision, RunOptions } from '../../shared/events';
import type { HelperModels, Profile } from '../../shared/ipc';
import { cleanTitle } from '../../shared/title';
import { instructionBlock, profileBlock, readProject, MAX_INSTRUCTIONS } from '../instructions';
import { repoMap } from '../repo-map';
import { runInThread } from './providers/thread-context';
import { agentKey } from './agent-key';
import { buildAgent, type AgentBlueprint, type BuiltAgent } from './agent-factory';
import { SqliteSaver, type ThreadCheckpointer } from './checkpointer';
import { contextLimit as limitOf } from './context';
import { seesImages, takesImagesInToolResults } from '../../shared/vision';
import { textOf } from './messages';
import { modelInfo, profileFor, type ModelProfile } from './profiles';
import { AsyncLocalStorageProviderSingleton } from '@langchain/core/singletons';
import { ModelStatus } from './model-status';
import { StreamNormalizer, ThreadStream, type Emit, type StreamChunk } from './stream-normalizer';
import { errorMessage } from '../../shared/errors';
import { folderNote } from './prompts';

/** What an AgentService is made of. Everything is optional, so a test can make one from a model alone. */
export interface AgentDeps {
  /** The model for an id like "provider:model", at the variant chosen for it unless one is given ("" is the provider's default). Called when an agent is first built. */
  resolveModel?: (id: string, variant?: string) => Promise<BaseLanguageModel> | BaseLanguageModel;
  /** The tools the app provides. */
  tools?: () => any[];
  /** Tools from connected MCP servers. */
  externalTools?: () => Promise<any[]>;
  /** Where each chat's saved graph state lives. In memory when not given. */
  checkpointer?: ThreadCheckpointer;
  /** Where summarized history and oversized tool results are kept: app data, never the user's workspace. */
  spillDir?: string;
  /** How the harness is tuned for a model; by default the profile that applies to it. The eval runner sets it, to compare profiles. */
  profileFor?: (model: string, contextWindow: number) => ModelProfile;
  /** Context window overrides by "provider:model". */
  contextOverrides?: () => Record<string, number>;
  /** Resolves a model's context window in tokens (provider metadata + user overrides). */
  contextLimit?: (model: string) => number;
  /** The user's own additions: standing instructions, memory, and where the enabled skills are. */
  personal?: {
    instructions: () => string;
    profile?: () => Profile;
    memory?: () => string;
    skillSources: (workspace: string) => string[];
    userSkillsDir: string;
    pluginsDir?: string;
  };
  /** Sandbox access for checking edited files in code chats. */
  diagnostics?: AgentBlueprint['diagnostics'];
  /** Whether a chat is in plan mode. */
  isPlanning?: (threadId: string) => boolean;
  /** Command prefixes always allowed in the project of a chat. */
  allowedCommands?: (threadId: string | undefined) => string[];
  /** Whether "provider:model" can be shown pictures. */
  seesImages?: (model: string) => boolean;
  /** Whether the provider accepts images directly inside tool result messages. */
  takesImagesInToolResults?: (model: string) => boolean;
  /** The chosen variant (reasoning effort etc.) per "provider:model"; part of what a model behaves like. */
  variantOf?: (model: string) => string;
  /** The models chosen for helper work; empty means the chat's own model. */
  helperModels?: () => Partial<HelperModels>;
  /** Tokens one run in a code chat may use before it asks whether to go on. */
  runBudget?: number;
  /** Whether a chat's next model call is refused (a huddle that used its budget). */
  callRefused?: (threadId: string) => boolean;
  /** Told of every model call in a run, helpers and summaries included. The eval runner meters with it. */
  callbacks?: BaseCallbackHandler[];
}

/**
 * Owns one deep agent per set of inputs and runs chats on them. Building an agent is `agent-factory`'s job, turning its stream
 * into events is `StreamNormalizer`'s; this keeps the agents, the chats' saved state, and what is running.
 */
/** A throwaway database with the app's tables, for runs that keep no history. */
const memoryDatabase = () => {
  const db = new DatabaseSync(':memory:');
  migrateDatabase(db);

  return db;
};

export class AgentService {
  private agents = new Map<string, BuiltAgent>();
  private streams = new Map<string, ThreadStream>();
  private threadRepoMaps = new Map<string, string>(); // pinned per thread+workspace so new subfolders mid-chat never bust the prompt cache
  private aborts = new Map<string, AbortController>();
  private checkpointer: ThreadCheckpointer;
  private d: Required<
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
    Pick<AgentDeps, 'spillDir' | 'personal' | 'allowedCommands' | 'isPlanning' | 'diagnostics' | 'runBudget' | 'callRefused' | 'callbacks'>;

  constructor(deps: AgentDeps = {}) {
    this.checkpointer = deps.checkpointer ?? new SqliteSaver(memoryDatabase());
    const contextOverrides = deps.contextOverrides ?? (() => ({}));
    this.d = {
      resolveModel: deps.resolveModel ?? ((id) => initChatModel(id) as any),
      tools: deps.tools ?? (() => []),
      externalTools: deps.externalTools ?? (async () => []),
      contextOverrides,
      contextLimit: deps.contextLimit ?? ((m) => limitOf(m, contextOverrides())),
      variantOf: deps.variantOf ?? (() => ''),
      profileFor: deps.profileFor ?? ((m, window) => profileFor(modelInfo(m, window))),
      seesImages: deps.seesImages ?? ((m) => seesImages(m)),
      takesImagesInToolResults: deps.takesImagesInToolResults ?? ((m) => takesImagesInToolResults(m)),
      helperModels: deps.helperModels ?? (() => ({})),
      spillDir: deps.spillDir,
      allowedCommands: deps.allowedCommands,
      isPlanning: deps.isPlanning,
      diagnostics: deps.diagnostics,
      personal: deps.personal,
      runBudget: deps.runBudget,
      callRefused: deps.callRefused,
      callbacks: deps.callbacks
    };
  }

  send(o: RunOptions, userText: string | unknown[], emit: Emit) {
    return this.run(o, { messages: [{ role: 'user', content: userText }] }, emit);
  }

  /** Continue a run that stopped at ask_user, with the user's answers (null when skipped). */
  answer(o: RunOptions, answers: AskAnswer[] | null, emit: Emit) {
    return this.run(o, new Command({ resume: { answers } }), emit);
  }

  resume(o: RunOptions, decisions: Decision[], emit: Emit) {
    return this.run(o, new Command({ resume: { decisions } }), emit);
  }

  /**
   * Summarize this thread's earlier messages now. Summarizing happens inside a model call, so this makes one tiny turn
   * with an internal note and shows none of its text; the user sees only the "summarized" divider.
   */
  compact(o: RunOptions, emit: Emit) {
    emit({ type: 'compacting' });
    const before = this.checkpointer.latestCheckpointId(o.threadId);
    let compacted: Parameters<Emit>[0] | undefined;
    const quiet: Emit = (e) => {
      if (e.type === 'token' || e.type === 'thought' || e.type === 'tool_start' || e.type === 'tool_end') {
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
      o,
      {
        messages: [
          {
            role: 'user',
            content: '[Mempengy] The earlier conversation was just summarized to free up space. Do not use any tools. Reply with "OK" and nothing else.'
          }
        ]
      },
      quiet,
      true
    );
  }

  /** A short title for a conversation, from its first message. Null if the model gives nothing usable or takes too long. */
  async title(threadId: string, model: string, user: string): Promise<string | null> {
    try {
      const m = await this.d.resolveModel(model, '');
      const prompt = `Write a title for this conversation based on the user's first message: 3 to 6 words, plain text, no quotes, no trailing punctuation. Reply with the title only.\n\nUser: ${user.slice(0, 600)}`;
      const out = await runInThread(threadId, () => m.invoke(prompt, { tags: ['nostream'], signal: AbortSignal.timeout(20_000) } as any));

      return cleanTitle(textOf((out as any).content));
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
    for (const k of this.threadRepoMaps.keys()) {
      if (k.startsWith(`${threadId}\0`)) {
        this.threadRepoMaps.delete(k);
      }
    }
  }

  // ---- building and running ----

  private async agentFor(o: RunOptions, compactNow: boolean): Promise<BuiltAgent> {
    const limit = this.d.contextLimit(o.model);
    const permission = o.permission ?? 'ask';
    const mode = o.mode ?? 'work';
    const sandbox = o.sandbox ?? { enabled: true, network: false };
    const externalTools = await this.d.externalTools().catch(() => [] as any[]);
    // Instructions and skills are part of what the agent is built from: when they change, so does the key.
    const memory = this.d.personal?.memory?.() ?? '';
    const profile = this.d.personal?.profile ? profileBlock(this.d.personal.profile()) : '';
    const added = o.folders ?? [];
    let map = '';
    if (mode === 'code') {
      const mapKey = `${o.threadId}\0${[o.workspace, ...added].join('\0')}`;
      const pinned = this.threadRepoMaps.get(mapKey);
      if (pinned !== undefined) {
        map = pinned;
      } else {
        const maps = await Promise.all(
          [o.workspace, ...added].map(async (dir) => {
            const text = await repoMap(dir);

            return text && added.length ? `Folder ${dir}:\n${text}` : text;
          })
        );
        map = maps.filter(Boolean).join('\n\n');
        this.threadRepoMaps.set(mapKey, map);
      }
    }

    // The main folder's instructions come first; together the folders' files stay within one file's limit.
    const folderDocs = added.flatMap((dir) => {
      const content = readProject(dir)?.content;

      return content ? [`## From ${dir}\n${content}`] : [];
    });
    const instructions = [
      profile,
      instructionBlock(
        this.d.personal?.instructions() ?? '',
        [o.instructions, [readProject(o.workspace)?.content, ...folderDocs].filter(Boolean).join('\n\n').slice(0, MAX_INSTRUCTIONS)]
          .filter(Boolean)
          .join('\n\n')
      ),
      folderNote(o.workspace, added, o.missingFolders ?? [], !!o.readOnlyFolders),
      map,
      memory,
      o.promptExtra
    ]
      .filter(Boolean)
      .join('\n\n');
    const skillSources = this.d.personal?.skillSources(o.workspace) ?? [];
    // Helper models: each is used only while it can be built. Summaries also need a window at least as big as the chat's, since they read all of it.
    const chosen = this.d.helperModels();
    const helpers: NonNullable<AgentBlueprint['helpers']> = {};
    for (const role of ['explore', 'research', 'quick'] as const) {
      const id = chosen[role];
      if (!id) {
        continue;
      }

      if (role === 'quick' && this.d.contextLimit(id) < limit) {
        continue;
      }

      try {
        helpers[role] = await this.d.resolveModel(id, '');
      } catch {
        // No key or unknown provider: that helper does its work on the chat's model.
      }
    }

    const helperIds = (['explore', 'research', 'quick'] as const).map((r) => (helpers[r] ? (chosen[r] ?? '') : ''));
    const tools = this.d.tools();
    const key = agentKey({
      workspace: o.workspace,
      folders: o.folders,
      readOnlyFolders: o.readOnlyFolders,
      model: o.model,
      helpers: helperIds,
      variant: this.d.variantOf(o.model),
      vision: this.d.seesImages(o.model),
      contextLimit: limit,
      permission,
      mode,
      sandbox,
      tools: tools.map((t) => t.name),
      externalTools: externalTools.map((t) => t.name as string),
      compactNow,
      instructions,
      skillSources,
      hat: o.hat ? `${o.hat.id}:${o.hat.prompt}${o.openRules ? ':open' : ''}${o.readOnly ? ':ro' : ''}` : ''
    });
    let built = this.agents.get(key);
    if (!built) {
      built = buildAgent({
        workspace: o.workspace,
        folders: o.folders,
        readOnlyFolders: o.readOnlyFolders,
        hat: o.hat,
        openRules: o.openRules,
        readOnly: o.readOnly,
        personaName: this.d.personal?.profile?.().personaName,
        model: await this.d.resolveModel(o.model),
        helpers,
        // Which profile applies follows from the model and its window, both of which are in the key.
        profile: this.d.profileFor(o.model, limit),
        helperProfiles: {
          explore: helpers.explore ? this.d.profileFor(chosen.explore!, this.d.contextLimit(chosen.explore!)) : undefined,
          research: helpers.research ? this.d.profileFor(chosen.research!, this.d.contextLimit(chosen.research!)) : undefined
        },
        images: { vision: this.d.seesImages(o.model), inToolResults: this.d.takesImagesInToolResults(o.model) },
        permission,
        mode,
        sandbox,
        contextLimit: limit,
        compactNow,
        tools,
        externalTools,
        allowedCommands: this.d.allowedCommands,
        isPlanning: this.d.isPlanning,
        diagnostics: this.d.diagnostics,
        instructions,
        skillSources,
        checkpointer: this.checkpointer,
        spillDir: this.d.spillDir,
        runBudget: this.d.runBudget,
        callRefused: this.d.callRefused,
        userSkillsDir: this.d.personal?.userSkillsDir,
        pluginsDir: this.d.personal?.pluginsDir
      });
      this.agents.set(key, built);
    }

    return built;
  }

  private threadStream(threadId: string): ThreadStream {
    let s = this.streams.get(threadId);
    if (!s) {
      this.streams.set(threadId, (s = new ThreadStream()));
    }

    return s;
  }

  /**
   * A chat's run. It may be started from inside another chat's tool call (the facilitator's huddle_start wakes the experts), and
   * LangGraph hands the caller's config to anything started inside it: the expert's whole run came out namespaced as the tool's
   * sub-agent, which no transcript draws, and its checkpoints nested under the caller's. So it starts with no ambient context.
   */
  private run(o: RunOptions, input: unknown, emit: Emit, compactNow = false) {
    return AsyncLocalStorageProviderSingleton.getInstance().run(undefined, () => runInThread(o.threadId, () => this.runDetached(o, input, emit, compactNow)));
  }

  private async runDetached(o: RunOptions, input: unknown, emit: Emit, compactNow: boolean) {
    const ac = new AbortController();
    this.aborts.set(o.threadId, ac);
    emit({ type: 'run_start', threadId: o.threadId });
    try {
      const { agent, limit } = await this.agentFor(o, compactNow);
      const normalizer = new StreamNormalizer({
        limit,
        thread: this.threadStream(o.threadId),
        emit,
        onCompacted: (summary) => {
          if (compactNow) {
            emit({ type: 'usage', input: Math.ceil((summary?.length ?? 0) / 4), limit });
          }
        }
      });
      const stream = await agent.stream(input as any, {
        configurable: {
          thread_id: o.threadId,
          workspace: o.workspace,
          folders: o.folders ?? [],
          readOnlyFolders: !!o.readOnlyFolders,
          model: o.model,
          vision: this.d.seesImages(o.model),
          steer: o.steer
        },
        streamMode: ['messages', 'updates', 'tasks', 'custom'],
        subgraphs: true,
        signal: ac.signal,
        callbacks: [...(this.d.callbacks ?? []), new ModelStatus(emit)]
      });
      for await (const chunk of stream as AsyncIterable<StreamChunk>) {
        normalizer.accept(chunk);
      }

      emit({ type: 'run_end', threadId: o.threadId, reason: normalizer.interrupted ? 'interrupted' : 'done' });
    } catch (e) {
      if (ac.signal.aborted) {
        emit({ type: 'run_end', threadId: o.threadId, reason: 'stopped' });
      } else {
        emit({ type: 'error', message: errorMessage(e) });
      }
    } finally {
      // A queued message can start the next run as this one ends: only clear our own controller.
      if (this.aborts.get(o.threadId) === ac) {
        this.aborts.delete(o.threadId);
      }
    }
  }
}
