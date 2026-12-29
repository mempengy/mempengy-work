import { MemorySaver, type BaseCheckpointSaver } from '@langchain/langgraph';
import type { CheckpointData, CheckpointHead, SaveMissing, StoredMessage } from '../data/checkpoint-types';
import { joinCheckpoint, joinWrite, splitCheckpoint, splitWrite } from './checkpoint-messages';
import { isCompactionNote, typeOf } from './internal-messages';

type MsgLike = NonNullable<Parameters<typeof isCompactionNote>[0]>;

/** How long the state of a chat nobody is running stays in memory after it was last asked for. */
const IDLE_MS = 10 * 60_000;

/** Whether the last turn in these messages is a manual compaction: its note, or the reply to it. */
function endsInCompactTurn(msgs: MsgLike[] | undefined): boolean {
  if (!Array.isArray(msgs) || !msgs.length) {
    return false;
  }

  const last = msgs[msgs.length - 1];

  return isCompactionNote(last) || (typeOf(last) === 'ai' && isCompactionNote(msgs[msgs.length - 2]));
}

/** `checkpointId` and its ancestors in a thread's root namespace; empty when the checkpoint is unknown. */
function rootAncestors(saver: MemorySaver, threadId: string, checkpointId: string): Set<string> {
  const keep = new Set<string>();
  const root = saver.storage[threadId]?.[''];
  let current: string | undefined = checkpointId;
  while (root && current && !keep.has(current) && root[current]) {
    keep.add(current);
    current = root[current][2] as string | undefined;
  }

  return keep;
}

/** The newest checkpoint of the root graph: their ids sort by the time they were made. */
const latestRootOf = (saver: MemorySaver, threadId: string): string | null =>
  Object.keys(saver.storage[threadId]?.[''] ?? {})
    .sort()
    .at(-1) ?? null;

/** What is in memory of a chat, told as the data tells it. */
function headInMemory(saver: MemorySaver, threadId: string): CheckpointHead {
  const prefix = `${JSON.stringify([threadId]).slice(0, -1)},`;
  const checkpoints = Object.values(saver.storage[threadId] ?? {}).reduce((total, namespace) => total + Object.keys(namespace).length, 0);
  const writes = Object.entries(saver.writes)
    .filter(([key]) => key.startsWith(prefix))
    .reduce((total, [, records]) => total + Object.keys(records).length, 0);

  return { latest: latestRootOf(saver, threadId), checkpoints, writes };
}

/** Drops from memory every write of a thread that `isDropped`. */
function dropWrites(saver: MemorySaver, threadId: string, isDropped: (namespace: string, checkpointId: string) => boolean): void {
  const prefix = `${JSON.stringify([threadId]).slice(0, -1)},`;
  for (const key of Object.keys(saver.writes)) {
    if (!key.startsWith(prefix)) {
      continue;
    }

    const [, namespace, checkpointId] = JSON.parse(key) as [string, string, string];
    if (isDropped(namespace, checkpointId)) {
      delete saver.writes[key];
    }
  }
}

const isSameHead = (left: CheckpointHead, right: CheckpointHead) =>
  left.latest === right.latest && left.checkpoints === right.checkpoints && left.writes === right.writes;

/** Drops from memory every checkpoint and write of a thread that is not in `keep`, nested namespaces included. */
function pruneInMemory(saver: MemorySaver, threadId: string, keep: Set<string>): void {
  const namespaces = saver.storage[threadId];
  for (const namespace of Object.keys(namespaces ?? {})) {
    if (namespace !== '') {
      delete namespaces[namespace];
      continue;
    }

    for (const id of Object.keys(namespaces[namespace])) {
      if (!keep.has(id)) {
        delete namespaces[namespace][id];
      }
    }
  }

  dropWrites(saver, threadId, (namespace, checkpointId) => namespace !== '' || !keep.has(checkpointId));
}

/** A chat whose saved state is in memory, or on its way there. */
interface LoadedChat {
  ready: Promise<void>;
  /** The hashes of the messages the data is known to have, so that only new ones are sent. */
  sent: Set<string>;
  holds: number;
  idle?: ReturnType<typeof setTimeout>;
  /** Saves on their way to the data. */
  saving: Set<Promise<unknown>>;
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
      chat = { ready: Promise.resolve(), sent: new Set(), holds: 0, saving: new Set(), isStale: true };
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
  private letGo(threadId: string): void {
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
      if (!chat.isStale && isSameHead(await this.kept.head(threadId), headInMemory(this, threadId))) {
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
  private async saving(chat: LoadedChat, save: Promise<void>): Promise<void> {
    chat.saving.add(save);
    try {
      await save;
    } catch (e) {
      chat.isStale = true;
      throw e;
    } finally {
      chat.saving.delete(save);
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
    const out = await super.put(config, checkpoint, metadata);
    const ns = namespaceOf(config);
    const [checkpointBytes, metadataBytes, parent] = this.storage[threadId][ns][checkpoint.id] as [Uint8Array, Uint8Array, string | undefined];
    const { bytes, holds, messages } = splitCheckpoint(checkpointBytes);
    const row = { ns, id: checkpoint.id, parent: parent ?? null, checkpoint: bytes, metadata: metadataBytes, holds };
    await this.saving(
      chat,
      this.send(chat, holds, messages, (sent) => this.kept.save(threadId, row, sent))
    );

    return out;
  }

  override async putWrites(
    config: Parameters<MemorySaver['putWrites']>[0],
    writes: Parameters<MemorySaver['putWrites']>[1],
    taskId: string,
    taskPath?: string
  ) {
    const threadId = threadOf(config);
    const chat = await this.chat(threadId);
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
      await this.saving(
        chat,
        this.send(chat, holds, messages, (sent) => this.kept.saveWrites(threadId, rows, sent))
      );
    }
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

  /** The checkpoints that stay when a thread is cut at `checkpointId`. */
  private async ancestors(threadId: string, checkpointId: string): Promise<string[]> {
    await this.chat(threadId);
    const keep = rootAncestors(this, threadId, checkpointId);
    if (!keep.size) {
      throw new Error(`Checkpoint ${checkpointId} was not found for this conversation.`);
    }

    return [...keep];
  }

  /** Rewind a thread's graph state to the exact checkpoint (or clear it when null). */
  async truncateTo(threadId: string, checkpointId: string | null) {
    if (!checkpointId) {
      await this.deleteThread(threadId);

      return;
    }

    await this.kept.truncate(threadId, await this.ancestors(threadId, checkpointId));
    // What the data still has is read again, so that nothing is taken to be there that was just dropped.
    this.letGo(threadId);
  }

  /**
   * Copy a thread's graph state into a new thread.
   * When upToCheckpointId is a string, copies only its ancestor chain in the root namespace.
   * When null, copies nothing. When undefined, copies all checkpoints and writes.
   */
  async copyThread(fromThreadId: string, toThreadId: string, upToCheckpointId?: string | null) {
    if (upToCheckpointId === null) {
      return;
    }

    const keep = upToCheckpointId === undefined ? null : await this.ancestors(fromThreadId, upToCheckpointId);
    await this.kept.copy(fromThreadId, toThreadId, keep);
    this.letGo(toThreadId);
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
 * What the app asks of a checkpointer beyond what LangGraph needs: a chat's saved graph state can be found, cut back, copied and removed.
 * `DatabaseSaver` is the one that keeps it, `InMemoryCheckpointer` the one that does not.
 */
export interface ThreadCheckpointer extends BaseCheckpointSaver {
  /** The newest root checkpoint of a chat, or null before it has any. */
  latestCheckpointId(threadId: string): Promise<string | null>;
  /** Walk back past any trailing manual-compaction turns in the root checkpoint chain. */
  checkpointBeforeCompact?(threadId: string): Promise<string | null>;
  /** Back to exactly that checkpoint, or to nothing when null. */
  truncateTo(threadId: string, checkpointId: string | null): Promise<void>;
  /** A copy of a chat's state in a new chat: up to a checkpoint, nothing (null), or everything (undefined). */
  copyThread(fromThreadId: string, toThreadId: string, upToCheckpointId?: string | null): Promise<void>;
  deleteThread(threadId: string): Promise<void>;
  /** Reads the chat again when memory is not what the data has. */
  refresh?(threadId: string): Promise<void>;
  /** Calls `listener` each time a chat's saved state is read from the data: what was remembered about the chat may no longer hold. */
  onReread?(listener: (threadId: string) => void): void;
  /** Keeps what is in memory of a chat while it runs, where there is something to let go of. */
  hold?(threadId: string): () => void;
}
