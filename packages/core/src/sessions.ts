import { liveChatFrom, SEQ_PER_EPOCH, type Cluster } from './cluster';
import { LeaseLostError, type RunLeases } from './run-leases';
import { recoverLostRuns } from './session-recovery';
import type { OrphanedRun } from './data/database/control-plane';
import { readHistory } from './session-history';
import type { Attachment } from '@mempengy/shared/attachments';
import { currentOwnerId, isUnscopedNow } from './ownership';
import { afterRun, clearQueue, dequeue, emptyQueue, enqueue, nextToSend, release, resume, take, type Queue, type Queued } from '@mempengy/shared/queue';
import type { AgentEvent } from '@mempengy/shared/events';
import { foldItem, type ChatDelta, type ChatSnapshot, type LiveChat, type SessionItem } from '@mempengy/shared/session';
import { fromItems, type Status, type TState } from '@mempengy/shared/transcript';
import { randomUUID } from 'node:crypto';
import type { ThreadStore } from './threads';
import type { TranscriptStore } from './transcript-store';
import { ChatSession, isMoment, NOT_SAVED, TRANSIENT } from './session-events';

/** Somewhere to send deltas: a window. Kept abstract so sessions can be tested without Electron. */
export interface Sink {
  send(delta: ChatDelta): void;
  alive(): boolean;
}

/** Idle chats kept in memory; older ones are rebuilt from the log when next looked at. */
const MAX_IDLE = 30;

/**
 * Holds every chat's authoritative state. Everything that happens in a chat goes through here: it is saved, folded into the
 * state, and sent to the attached windows. A window that reloads asks for a snapshot and carries on from there.
 */
export class SessionStore {
  private sessions = new Map<string, ChatSession>();
  private sinks = new Set<Sink>();
  private sinkOwners = new Map<Sink, string>();
  /**
   * The highest `seq` given out in any chat. A chat rebuilt after being dropped from memory starts from here, so its numbers are
   * always above what a window has already seen and a window can tell something happened in between.
   */
  private highest = 0;

  /** Per-thread FIFO chain for fire-and-forget DB writes so events/meta persist in exact order. */
  private writeChains = new Map<string, Promise<void>>();

  constructor(
    private threads: Pick<ThreadStore, 'get' | 'meta' | 'setQueue' | 'setUsage' | 'cachedResourceThreadId'> & Partial<Pick<ThreadStore, 'ownerOf'>>,
    private transcripts: Pick<TranscriptStore, 'appendEvent' | 'appendUser' | 'load' | 'forget'>,
    private maxIdle = MAX_IDLE,
    private leases?: RunLeases
  ) {}

  private cluster?: Cluster;

  /**
   * Joins the other servers on this database: their changes to a chat reach the windows here, and numbers keep rising when one takes
   * a chat over (the lease epoch sets the floor; a jump makes a window fetch the chat again).
   */
  joinCluster(cluster: Cluster): void {
    this.cluster = cluster;
    cluster.onDelta((ownerId, delta) => this.receive(ownerId, delta));
    this.leases?.onTaken((threadId, epoch) => this.raiseSeq(threadId, epoch * SEQ_PER_EPOCH));
  }

  private raiseSeq(threadId: string, floor: number) {
    this.highest = Math.max(this.highest, floor);
    const session = this.sessions.get(threadId);
    if (session) {
      session.seq = Math.max(session.seq, floor);
    }
  }

  /** Another process changed a chat: keep this copy (if any) current and show the change to the windows here. */
  private receive(ownerId: string, delta: ChatDelta) {
    this.highest = Math.max(this.highest, delta.seq);
    const session = this.sessions.get(delta.threadId);
    if (session && !delta.transient) {
      session.state = foldItem(session.state, delta.item, delta.at);
      session.seq = Math.max(session.seq, delta.seq);
    }

    this.deliver(ownerId, delta);
  }

  private enqueueWrite(threadId: string, fn: () => Promise<void>): void {
    const prev = this.writeChains.get(threadId) ?? Promise.resolve();
    // A run whose chat was taken by another server writes nothing more: what it was saving is now the new holder's to say.
    const guarded = () => fn().catch((e: unknown) => (e instanceof LeaseLostError ? undefined : Promise.reject(e)));
    const next = prev.then(guarded, guarded).finally(() => {
      if (this.writeChains.get(threadId) === next) {
        this.writeChains.delete(threadId);
      }
    });
    this.writeChains.set(threadId, next);
  }

  /** Wait for any pending background DB writes for a thread (or all threads) to settle. */
  async flush(threadId?: string): Promise<void> {
    if (threadId) {
      await this.writeChains.get(threadId);

      return;
    }

    await Promise.all([...this.writeChains.values()]);
  }

  /** How many chats are held in memory. */
  get loaded() {
    return this.sessions.size;
  }

  /** Checking for background work must not load transcripts or wake a chat waiting for approval. */
  hasRunningChat() {
    return [...this.sessions.values()].some((session) => session.state.status === 'running');
  }

  /** Live status of a chat if currently held in memory, without loading idle chats from disk. */
  statusOf(threadId: string): Status | null {
    return this.sessions.get(threadId)?.state.status ?? null;
  }

  /** Run once at startup: ends the runs that were under way when the app quit (see `recoverLostRuns`). Returns the chats fixed. */
  async recover(findOrphans: () => Promise<OrphanedRun[]>): Promise<string[]> {
    const { threads, transcripts, leases } = this;

    return recoverLostRuns({ threads, transcripts, leases, findOrphans, isRunning: (id) => this.statusOf(id) === 'running' });
  }

  /** Ensure a chat's transcript and meta are loaded into memory from the database. */
  async ensure(threadId: string): Promise<ChatSnapshot> {
    await this.flush(threadId);
    if (this.maxIdle === 0) {
      if (!(await this.threads.get(threadId))) {
        throw new Error('Chat not found');
      }

      const [{ queue, usage }, items] = await Promise.all([this.threads.meta(threadId), this.transcripts.load(threadId)]);

      return { state: { ...fromItems(items), queue, usage }, seq: this.highest };
    }

    let session = this.sessions.get(threadId);
    if (session && !this.canSee(session)) {
      throw new Error('Chat not found');
    }

    if (!session) {
      // The chat must be this user's: the database narrows this lookup to their rows.
      if (!(await this.threads.get(threadId))) {
        throw new Error('Chat not found');
      }

      // A chat another server runs has live state that is in no log yet: ask that server.
      const live = this.cluster && this.leases ? await liveChatFrom(this.cluster, this.leases, threadId) : undefined;
      session = this.sessions.get(threadId);
      if (!session && live) {
        session = this.adopt(threadId, live.state, live.seq);
      }
    }

    if (!session) {
      const [{ queue, usage }, items] = await Promise.all([this.threads.meta(threadId), this.transcripts.load(threadId)]);
      // Re-check in case a live event created the session while awaiting.
      session = this.sessions.get(threadId);
      if (!session) {
        session = this.adopt(threadId, { ...fromItems(items), queue, usage }, this.highest);
      }
    }

    if (!session.hasHistory) {
      await readHistory(threadId, session, { threads: this.threads, transcripts: this.transcripts, flush: () => this.flush(threadId) });
    }

    session.lastUsed = Date.now();

    return { state: session.state, seq: session.seq };
  }

  /** Throws unless the chat is the current user's. For handlers that act on a chat by its id without otherwise reading it. */
  async assertOwned(threadId: string): Promise<void> {
    const session = this.sessions.get(threadId);
    if (session ? !this.canSee(session) : !(await this.threads.get(threadId))) {
      throw new Error('Chat not found');
    }
  }

  /** A window starts listening. Returns the chats that are working now, so it can load them. Attaching twice is harmless. */
  attach(sink: Sink): LiveChat[] {
    this.sinks.add(sink);
    this.sinkOwners.set(sink, currentOwnerId());

    return [...this.sessions]
      .filter(([, session]) => this.canSee(session) && (session.state.status === 'running' || session.state.status === 'approval'))
      .map(([threadId, session]) => ({ threadId, status: session.state.status }));
  }

  detach(sink: Sink) {
    this.sinks.delete(sink);
    this.sinkOwners.delete(sink);
  }

  snapshot(threadId: string): ChatSnapshot {
    const session = this.session(threadId);

    return { state: session.state, seq: session.seq };
  }

  /** Something happened in a chat. `threadId` is the chat that works; an artifact draft is shown in the chat that owns the artifact. */
  emit(threadId: string, event: AgentEvent) {
    const session = this.session(threadId); // before saving: a session made now must not also replay this event
    if (!NOT_SAVED.has(event.type) && !isMoment(event)) {
      this.enqueueWrite(threadId, () => this.transcripts.appendEvent(threadId, event));
    }

    if (event.type === 'usage') {
      const usage = { input: event.input, limit: event.limit };
      this.enqueueWrite(threadId, () => this.threads.setUsage(threadId, usage));
    }

    if (TRANSIENT.has(event.type) || isMoment(event)) {
      const target = event.type === 'artifact_draft' || event.type === 'artifact_changed' ? this.threads.cachedResourceThreadId(threadId) : threadId;
      this.broadcast({ threadId: target, seq: this.sessions.get(target)?.seq ?? 0, at: Date.now(), transient: true, item: { kind: 'event', event } });

      return;
    }

    this.apply(threadId, session, { kind: 'event', event });
  }

  /** The user sent a message. */
  async user(
    threadId: string,
    text: string,
    {
      attachments,
      checkpointId,
      quiet = false,
      replyTo,
      focusHatId
    }: { attachments: Attachment[]; checkpointId: string | null; quiet?: boolean; replyTo?: string; focusHatId?: string }
  ): Promise<number> {
    await this.ensure(threadId);
    const session = this.session(threadId);
    const id = await this.transcripts.appendUser(threadId, text, { attachments, checkpointId, quiet, replyTo, focusHatId });
    this.apply(threadId, session, {
      kind: 'user',
      text,
      ...(attachments.length ? { attachments } : {}),
      ...(quiet ? { quiet } : {}),
      ...(replyTo ? { replyTo } : {})
    });

    return id;
  }

  /** The chat was rewound: rebuild from the saved history, which has no context usage or waiting messages, and tell the windows to replace what they have. */
  async rewound(threadId: string): Promise<void> {
    await this.flush(threadId);
    const session = this.session(threadId);
    session.state = fromItems(await this.transcripts.load(threadId));
    session.hasHistory = true;
    this.apply(threadId, session, { kind: 'reset', state: session.state });
  }

  // ---- Messages typed while the agent is busy. They are kept here, so a reload cannot lose them or stall them. ----

  /** Returns false when the queue is full. */
  enqueue(threadId: string, text: string, attachments: Attachment[], to?: string): boolean {
    const queue = enqueue(this.queueOf(threadId), { id: randomUUID(), text: text.trim(), attachments, ...(to ? { to } : {}) });
    if (!queue) {
      return false;
    }

    this.setQueue(threadId, queue);

    return true;
  }

  unqueue(threadId: string, id: string) {
    this.setQueue(threadId, dequeue(this.queueOf(threadId), id));
  }

  /** A message for a sub-agent becomes one for the chat's agent. */
  release(threadId: string, id: string) {
    this.setQueue(threadId, release(this.queueOf(threadId), id));
  }

  /** One waiting message, taken off the queue wherever it is in it. Null if it is gone. */
  take(threadId: string, id: string): Queued | null {
    const taken = take(this.queueOf(threadId), id);
    if (taken) {
      this.setQueue(threadId, taken.rest);
    }

    return taken?.item ?? null;
  }

  clearQueue(threadId: string) {
    this.setQueue(threadId, clearQueue());
  }

  resumeQueue(threadId: string) {
    this.setQueue(threadId, resume(this.queueOf(threadId)));
  }

  /**
   * The run just ended: a stop or error pauses the queue; otherwise this returns the next message to send, already taken off it.
   * With `resumed`, the user lifted a pause: the agent is free after a stop or an error too, so the next message goes.
   */
  takeNext(threadId: string, resumed = false): Queued | null {
    const status = this.session(threadId).state.status;
    const queue = resumed ? this.queueOf(threadId) : afterRun(this.queueOf(threadId), status);
    const free = resumed && (status === 'stopped' || status === 'error') ? 'idle' : status;
    const next = nextToSend(queue, free);
    this.setQueue(threadId, next ? next.rest : queue);

    return next?.item ?? null;
  }

  private queueOf(threadId: string): Queue {
    return this.session(threadId).state.queue ?? emptyQueue();
  }

  private setQueue(threadId: string, queue: Queue) {
    const session = this.session(threadId);
    if (queue === session.state.queue || (!session.state.queue && !queue.items.length && !queue.paused)) {
      return;
    }

    this.enqueueWrite(threadId, () => this.threads.setQueue(threadId, queue));
    this.apply(threadId, session, { kind: 'queue', queue });
  }

  /** The chat is gone. */
  drop(threadId: string) {
    this.enqueueWrite(threadId, async () => {
      this.transcripts.forget(threadId);
    });
    this.sessions.delete(threadId);
  }

  private canSee(session: ChatSession): boolean {
    return isUnscopedNow() || session.ownerId === currentOwnerId();
  }

  private adopt(threadId: string, state: TState, seq: number): ChatSession {
    // The chat's own owner where it is known: what brings a chat into memory may be work that sees every user, such as a sweep.
    const session = new ChatSession(state, seq, this.threads.ownerOf?.(threadId) ?? currentOwnerId());
    this.sessions.set(threadId, session);
    this.evict(threadId);

    return session;
  }

  private session(threadId: string): ChatSession {
    let session = this.sessions.get(threadId);
    if (session && !this.canSee(session)) {
      throw new Error('Chat not found');
    }

    if (!session) {
      session = this.adopt(threadId, fromItems([]), this.highest);
      session.hasHistory = false;
      if (!this.canSee(session)) {
        this.sessions.delete(threadId);
        throw new Error('Chat not found');
      }
    }

    session.lastUsed = Date.now();

    return session;
  }

  /** Past the limit, the idle chats used longest ago leave memory. Never the one just asked for, never one that is working. */
  private evict(keep: string) {
    const idle = [...this.sessions].filter(([id, session]) => id !== keep && !session.busy).sort((left, right) => left[1].lastUsed - right[1].lastUsed);
    for (const [id] of idle.slice(0, Math.max(0, idle.length + 1 - this.maxIdle))) {
      this.sessions.delete(id);
    }
  }

  private apply(threadId: string, session: ChatSession, item: SessionItem) {
    const at = Date.now();
    session.state = foldItem(session.state, item, at);
    session.seq++;
    this.highest = Math.max(this.highest, session.seq);
    this.broadcast({ threadId, seq: session.seq, at, item });
  }

  private broadcast(delta: ChatDelta) {
    // A delta goes to the windows of the chat's owner only.
    const owner = this.sessions.get(delta.threadId)?.ownerId ?? this.threads.ownerOf?.(delta.threadId) ?? currentOwnerId();
    this.deliver(owner, delta);
    this.cluster?.publishDelta(owner, delta);
  }

  /** To the windows attached to this process. */
  private deliver(owner: string, delta: ChatDelta) {
    for (const sink of [...this.sinks]) {
      if (!sink.alive()) {
        this.sinks.delete(sink);
        this.sinkOwners.delete(sink);
      } else if (this.sinkOwners.get(sink) === owner) {
        sink.send(delta);
      }
    }
  }
}
