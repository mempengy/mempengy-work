import { MemorySaver, type BaseCheckpointSaver } from '@langchain/langgraph';
import type { CheckpointData, SaveMissing, StoredMessage } from '../../data/checkpoint-types';
import { joinCheckpoint, joinWrite, splitCheckpoint, splitWrite } from './checkpoint-messages';
import { dropWrites, endsInCompactTurn, headInMemory, isSameHead, latestRootOf, pruneInMemory, rootAncestors, type MsgLike } from './checkpoint-memory';

/** How long the state of a chat nobody is running stays in memory after it was last asked for. */
const IDLE_MS = 10 * 60_000;

/** A chat whose saved state is in memory, or on its way there. */
interface LoadedChat {
  ready: Promise<void>;
  /** The hashes of the messages the data is known to have, so that only new ones are sent. */
  sent: Set<string>;
  holds: number;
  idle?: ReturnType<typeof setTimeout>;
  /** Saves on their way to the data, and how many were ever begun. */
  saving: Set<Promise<unknown>>;
  saves: number;
  /** Memory is not to be trusted: it is read again before it is next used. */
  isStale: boolean;
}

const threadOf = (config: { configurable?: Record<string, unknown> }) => config.configurable?.thread_id as string;
const namespaceOf = (config: { configurable?: Record<string, unknown> }) => (config.configurable?.checkpoint_ns ?? '') as string;

/**
 * LangGraph checkpointer on the chats' saved state. A chat's state is loaded when it is first asked for and let go once it has been idle;
 * each save sends the messages the data does not have yet, and no others.
 */
export class DatabaseSaver extends MemorySaver implements ThreadCheckpointer {
  private readonly loaded = new Map<string, LoadedChat>();
  private readonly rereadListeners: ((threadId: string) => void)[] = [];

  constructor(
    private readonly kept: CheckpointData,
    private readonly idleMs: number = IDLE_MS
  ) {
    super();
  }

  /** The chat's state, loaded if it is not in memory. */
  private async chat(threadId: string): Promise<LoadedChat> {
    let chat = this.loaded.get(threadId);
    if (!chat) {
      chat = { ready: Promise.resolve(), sent: new Set(), holds: 0, saving: new Set(), saves: 0, isStale: true };
      this.loaded.set(threadId, chat);
    }

    if (chat.isStale) {
      chat.isStale = false;
      chat.ready = this.read(threadId, chat).catch((e) => {
        this.letGo(threadId);
        throw e;
      });
    }

    this.restartIdle(threadId, chat);
    await chat.ready;

    return chat;
  }

  private async read(threadId: string, chat: LoadedChat): Promise<void> {
    const state = await this.kept.load(threadId);
    this.clearMemory(threadId);
    chat.sent.clear();
    const messages = new Map<string, Uint8Array>(state.messages.map(({ hash, message }) => [hash, message]));
    for (const row of state.checkpoints) {
      this.storage[threadId] ??= Object.create(null);
      this.storage[threadId][row.ns] ??= Object.create(null);
      this.storage[threadId][row.ns][row.id] = [joinCheckpoint(row.checkpoint, row.holds, messages), row.metadata, row.parent ?? undefined];
    }

    for (const row of state.writes) {
      const key = JSON.stringify([threadId, row.ns, row.checkpointId]);
      this.writes[key] ??= Object.create(null);
      this.writes[key][`${row.taskId},${row.index}`] = [row.taskId, row.channel, joinWrite(row.channel, row.value, row.holds, messages), row.path];
    }

    for (const hash of messages.keys()) {
      chat.sent.add(hash);
    }

    for (const listener of this.rereadListeners) {
      listener(threadId);
    }
  }

  private restartIdle(threadId: string, chat: LoadedChat): void {
    clearTimeout(chat.idle);
    chat.idle = setTimeout(() => (chat.holds ? this.restartIdle(threadId, chat) : this.letGo(threadId)), this.idleMs);
    chat.idle.unref?.();
  }

  /** Forgets what is in memory of a chat. It is loaded again when next asked for. */
  letGo(threadId: string): void {
    clearTimeout(this.loaded.get(threadId)?.idle);
    this.loaded.delete(threadId);
    this.clearMemory(threadId);
  }

  private clearMemory(threadId: string): void {
    delete this.storage[threadId];
    dropWrites(this, threadId, () => true);
  }

  /** Makes sure memory holds what the data does: another server may have continued, rewound or cleared the chat since it was read. */
  async refresh(threadId: string): Promise<void> {
    const chat = this.loaded.get(threadId);
    if (chat) {
      await chat.ready;
      await Promise.allSettled(chat.saving);
      const saves = chat.saves;
      const head = chat.isStale ? null : await this.kept.head(threadId);
      // A save made meanwhile is a run of this process at work: what differs is its own, on the way.
      if (head && (chat.saves !== saves || isSameHead(head, headInMemory(this, threadId)))) {
        return;
      }

      chat.isStale = true;
    }

    await this.chat(threadId);
  }

  onReread(listener: (threadId: string) => void): void {
    this.rereadListeners.push(listener);
  }

  /** Whether the chat's state is in memory. */
  isLoaded(threadId: string): boolean {
    return this.loaded.has(threadId);
  }

  /** Keeps a chat's state in memory while it is being run. Call the result when the run is over. */
  hold(threadId: string): () => void {
    void this.chat(threadId).catch(() => undefined);
    const chat = this.loaded.get(threadId)!;
    chat.holds++;

    return () => {
      chat.holds--;
    };
  }

  /** A save that fails leaves memory ahead of the data: it is not continued from. */
  private async saving<Result>(chat: LoadedChat, save: () => Promise<Result>): Promise<Result> {
    chat.saves++;
    const saved = save();
    chat.saving.add(saved);
    try {
      return await saved;
    } catch (e) {
      chat.isStale = true;
      throw e;
    } finally {
      chat.saving.delete(saved);
    }
  }

  /** Sends a save with the messages the data is not known to have, and again with those it says it is missing. */
  private async send(chat: LoadedChat, holds: string[], messages: StoredMessage[], save: (unsent: StoredMessage[]) => Promise<SaveMissing>): Promise<void> {
    const unsent = messages.filter((message) => !chat.sent.has(message.hash));
    let { missing } = await save(unsent);
    if (missing.length) {
      const wanted = new Set([...missing, ...unsent.map((message) => message.hash)]);
      ({ missing } = await save(messages.filter((message) => wanted.has(message.hash))));
    }

    if (missing.length) {
      throw new Error('The conversation could not be saved: some of its messages are missing.');
    }

    for (const hash of holds) {
      chat.sent.add(hash);
    }
  }

  override async getTuple(config: Parameters<MemorySaver['getTuple']>[0]) {
    await this.chat(threadOf(config));

    return super.getTuple(config);
  }

  override async *list(...[config, options]: Parameters<MemorySaver['list']>) {
    if (threadOf(config) !== undefined) {
      await this.chat(threadOf(config));
    }

    yield* super.list(config, options);
  }

  override async getDeltaChannelHistory(options: Parameters<MemorySaver['getDeltaChannelHistory']>[0]) {
    await this.chat(threadOf(options.config));

    return super.getDeltaChannelHistory(options);
  }

  override async put(...[config, checkpoint, metadata]: Parameters<MemorySaver['put']>) {
    const threadId = threadOf(config);
    const chat = await this.chat(threadId);

    return this.saving(chat, async () => {
      const out = await super.put(config, checkpoint, metadata);
      const ns = namespaceOf(config);
      const [checkpointBytes, metadataBytes, parent] = this.storage[threadId][ns][checkpoint.id] as [Uint8Array, Uint8Array, string | undefined];
      const { bytes, holds, messages } = splitCheckpoint(checkpointBytes);
      const row = { ns, id: checkpoint.id, parent: parent ?? null, checkpoint: bytes, metadata: metadataBytes, holds };
      await this.send(chat, holds, messages, (sent) => this.kept.save(threadId, row, sent));

      return out;
    });
  }

  override async putWrites(
    config: Parameters<MemorySaver['putWrites']>[0],
    writes: Parameters<MemorySaver['putWrites']>[1],
    taskId: string,
    taskPath?: string
  ) {
    const threadId = threadOf(config);
    const chat = await this.chat(threadId);

    await this.saving(chat, async () => {
      await super.putWrites(config, writes, taskId, taskPath);
      const ns = namespaceOf(config);
      const checkpointId = config.configurable!.checkpoint_id as string;
      const stored = this.writes[JSON.stringify([threadId, ns, checkpointId])] ?? {};
      const messages: StoredMessage[] = [];
      // All of this task's writes: LangGraph names them by task and a number it picks, and saving one again changes nothing.
      const rows = Object.entries(stored)
        .filter(([, [writer]]) => writer === taskId)
        .map(([key, record]) => {
          const [, channel, value, path] = record as [string, string, Uint8Array, string];
          const index = Number(key.slice(key.lastIndexOf(',') + 1));
          const split = splitWrite(channel, value);
          messages.push(...split.messages);

          return { ns, checkpointId, taskId, index, channel, value: split.bytes, path: path ?? '', holds: split.holds };
        });
      if (rows.length) {
        const holds = rows.flatMap((row) => row.holds);
        await this.send(chat, holds, messages, (sent) => this.kept.saveWrites(threadId, rows, sent));
      }
    });
  }

  override async deleteThread(threadId: string) {
    await this.kept.delete(threadId);
    this.letGo(threadId);
  }

  /** Latest root checkpoint id for a thread, or null if the thread has no saved graph state yet. */
  async latestCheckpointId(threadId: string): Promise<string | null> {
    await this.refresh(threadId);

    return latestRootOf(this, threadId);
  }

  /** Walk back from the latest root checkpoint past any trailing manual-compaction turns. */
  async checkpointBeforeCompact(threadId: string): Promise<string | null> {
    let current = await this.latestCheckpointId(threadId);
    const root = this.storage[threadId]?.[''];
    if (!root || !current) {
      return current;
    }

    const seen = new Set<string>();
    while (current && !seen.has(current) && root[current]) {
      seen.add(current);
      const [raw, , parent] = root[current] as [Uint8Array, Uint8Array, string | undefined];
      const loadedCheckpoint = (await this.serde.loadsTyped('json', raw)) as { channel_values?: { messages?: MsgLike[] } };
      if (!endsInCompactTurn(loadedCheckpoint?.channel_values?.messages)) {
        return current;
      }

      current = parent ?? null;
    }

    return current;
  }
}

/** Pure in-memory `ThreadCheckpointer` with zero database dependency (default for unit tests and ephemeral agents). */
export class InMemoryCheckpointer extends MemorySaver implements ThreadCheckpointer {
  async latestCheckpointId(threadId: string): Promise<string | null> {
    return latestRootOf(this, threadId);
  }

  /** Back to exactly that checkpoint: what came after it is dropped, since LangGraph resumes from the newest checkpoint it holds. */
  async truncateTo(threadId: string, checkpointId: string | null) {
    if (!checkpointId) {
      await this.deleteThread(threadId);

      return;
    }

    const keep = rootAncestors(this, threadId, checkpointId);
    if (!keep.size) {
      throw new Error(`Checkpoint ${checkpointId} was not found for this conversation.`);
    }

    pruneInMemory(this, threadId, keep);
  }

  async copyThread(fromThreadId: string, toThreadId: string, upToCheckpointId?: string | null) {
    if (upToCheckpointId === null) {
      return;
    }

    const source = this.storage[fromThreadId];
    if (!source) {
      return;
    }

    const keep = upToCheckpointId === undefined ? null : rootAncestors(this, fromThreadId, upToCheckpointId);
    if (keep && !keep.size) {
      throw new Error(`Checkpoint ${upToCheckpointId} was not found for this conversation.`);
    }

    this.storage[toThreadId] = Object.create(null);
    for (const [ns, checkpoints] of Object.entries(source)) {
      if (!keep) {
        this.storage[toThreadId][ns] = { ...checkpoints };
      } else if (ns === '') {
        this.storage[toThreadId][ns] = Object.fromEntries(Object.entries(checkpoints).filter(([id]) => keep.has(id)));
      }
    }
  }
}

/**
 * What the app asks of a checkpointer beyond what LangGraph needs: a chat's newest saved state can be found, and what is held of it in
 * memory can be let go. `DatabaseSaver` reads the data, `InMemoryCheckpointer` keeps none. Cutting a chat back and copying it are the
 * data's (`ThreadData.rewind` and `fork`).
 */
export interface ThreadCheckpointer extends BaseCheckpointSaver {
  /** The newest root checkpoint of a chat, or null before it has any. */
  latestCheckpointId(threadId: string): Promise<string | null>;
  /** Walk back past any trailing manual-compaction turns in the root checkpoint chain. */
  checkpointBeforeCompact?(threadId: string): Promise<string | null>;
  deleteThread(threadId: string): Promise<void>;
  /** Reads the chat again when memory is not what the data has. */
  refresh?(threadId: string): Promise<void>;
  /** Calls `listener` each time a chat's saved state is read from the data: what was remembered about the chat may no longer hold. */
  onReread?(listener: (threadId: string) => void): void;
  /** Forgets what is in memory of a chat whose saved state changed in the data. */
  letGo?(threadId: string): void;
  /** Keeps what is in memory of a chat while it runs, where there is something to let go of. */
  hold?(threadId: string): () => void;
}
