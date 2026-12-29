import { randomUUID } from 'node:crypto';
import type { ChatDelta, ChatSnapshot } from '@mempengy/shared/session';
import { currentOwnerId, runAsOwner } from '../ownership';
import type { RunLeases } from '../run-leases';
import type { AppDb } from '../domains';
import type { Notifications } from '../storage';
import { OverflowChannel } from './overflow-channel';

export { OverflowChannel } from './overflow-channel';
export { Synced } from './synced';

/** What a process asks of another: a name, its arguments (JSON), and whose request it is, so it runs as that person. */
type Call = { kind: 'call'; id: string; from: string; method: string; args: unknown[]; ownerId: string };
type Reply = { kind: 'reply'; id: string; isOk: boolean; value?: unknown; message?: string };

/** A chat change published for the other processes' windows. */
interface DeltaMessage {
  origin: string;
  ownerId: string;
  delta: ChatDelta;
}

const CALL_TIMEOUT_MS = 30_000;

/** Room for the changes one lease holds in a chat: the epoch times this is the lowest number the holder uses. */
export const SEQ_PER_EPOCH = 2 ** 24;

/** A channel name for a process: letters, digits and underscores only, and short enough for Postgres. */
const nodeChannel = (nodeId: string) => `pengy_node_${nodeId.replaceAll(/[^a-z0-9]/gi, '_').toLowerCase()}`.slice(0, 63);

/**
 * How the server processes on one database talk to each other: chat changes for every window, and a call to the process that is
 * running a chat (the one that holds its lease) when a request lands on another. Needs a database that carries messages (Postgres).
 */
export interface ClusterOptions {
  /** This process; the same name the run leases are held under. */
  nodeId: string;
  onFailure?: (failure: Error) => void;
  callTimeoutMs?: number;
}

export class Cluster {
  readonly nodeId: string;
  private readonly onFailure: (failure: Error) => void;
  private readonly callTimeoutMs: number;
  private readonly deltas: OverflowChannel;
  private readonly notices: OverflowChannel;
  private readonly mailbox: OverflowChannel;
  private readonly pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private readonly servers: { accepts: (method: string) => boolean; handle: (method: string, args: unknown[], ownerId: string) => Promise<unknown> }[] = [];
  private readonly stops: (() => void)[] = [];
  /** Other processes' mailboxes are written to by name; they need no listener here. */
  private readonly otherMailboxes = new Map<string, OverflowChannel>();

  constructor(
    private readonly db: AppDb,
    readonly notifications: Notifications,
    options: ClusterOptions
  ) {
    this.nodeId = options.nodeId;
    this.onFailure = options.onFailure ?? (() => undefined);
    this.callTimeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
    const { onFailure } = this;
    const { nodeId } = this;
    this.deltas = new OverflowChannel(db, notifications, 'pengy_chat', onFailure);
    this.notices = new OverflowChannel(db, notifications, 'pengy_notice', onFailure);
    this.mailbox = new OverflowChannel(db, notifications, nodeChannel(nodeId), onFailure);
    this.stops.push(this.mailbox.subscribe((text) => this.receive(JSON.parse(text) as Call | Reply)));
  }

  /** Sends a chat change to the other processes' windows. */
  publishDelta(ownerId: string, delta: ChatDelta): void {
    const message: DeltaMessage = { origin: this.nodeId, ownerId, delta };
    this.deltas.publish(JSON.stringify(message));
  }

  /** Calls `listener` for each chat change another process made. Returns how to stop. */
  onDelta(listener: (ownerId: string, delta: ChatDelta) => void): () => void {
    const stop = this.deltas.subscribe((text) => {
      const message = JSON.parse(text) as DeltaMessage;
      if (message.origin !== this.nodeId) {
        listener(message.ownerId, message.delta);
      }
    });
    this.stops.push(stop);

    return stop;
  }

  /** Tells the other processes that something they keep a copy of changed (`topic` says what; `body` is JSON). */
  publishNotice(topic: string, body: unknown): void {
    this.notices.publish(JSON.stringify({ origin: this.nodeId, topic, body }));
  }

  /** Calls `listener` for each notice another process sent on `topic`. Returns how to stop. */
  onNotice(topic: string, listener: (body: unknown) => void): () => void {
    const stop = this.notices.subscribe((text) => {
      const notice = JSON.parse(text) as { origin: string; topic: string; body: unknown };
      if (notice.origin !== this.nodeId && notice.topic === topic) {
        listener(notice.body);
      }
    });
    this.stops.push(stop);

    return stop;
  }

  /** Adds how this process answers the calls other processes make to it, for the methods `accepts` says are its. */
  serve(handle: (method: string, args: unknown[], ownerId: string) => Promise<unknown>, accepts: (method: string) => boolean = () => true): void {
    this.servers.push({ accepts, handle });
  }

  /** Asks the process `nodeId` to do `method` as `ownerId` and returns what it answers. Rejects when it fails or does not answer in time. */
  call(nodeId: string, method: string, args: unknown[], caller: string | { ownerId: string; timeoutMs: number }): Promise<unknown> {
    const { ownerId, timeoutMs } = typeof caller === 'string' ? { ownerId: caller, timeoutMs: this.callTimeoutMs } : caller;
    const id = randomUUID();
    const result = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('The server running this chat did not answer in time.'));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
    });
    this.mailboxOf(nodeId).publish(JSON.stringify({ kind: 'call', id, from: this.nodeId, method, args, ownerId } satisfies Call));

    return result;
  }

  private mailboxOf(nodeId: string): OverflowChannel {
    let mailbox = this.otherMailboxes.get(nodeId);
    if (!mailbox) {
      mailbox = new OverflowChannel(this.db, this.notifications, nodeChannel(nodeId), this.onFailure);
      this.otherMailboxes.set(nodeId, mailbox);
    }

    return mailbox;
  }

  private receive(message: Call | Reply): void {
    if (message.kind === 'reply') {
      const waiting = this.pending.get(message.id);
      if (!waiting) {
        return;
      }

      this.pending.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.isOk) {
        waiting.resolve(message.value);
      } else {
        waiting.reject(new Error(message.message ?? 'The call failed.'));
      }

      return;
    }

    void this.answer(message);
  }

  private async answer(call: Call): Promise<void> {
    let reply: Reply;
    try {
      const server = this.servers.find((candidate) => candidate.accepts(call.method));
      if (!server) {
        throw new Error('This server does not take that call.');
      }

      // The call arrives from the database's listener, with no user: it is carried out as the person it was made for.
      const value = await runAsOwner(call.ownerId, () => server.handle(call.method, call.args, call.ownerId));
      reply = { kind: 'reply', id: call.id, isOk: true, value };
    } catch (failure) {
      reply = { kind: 'reply', id: call.id, isOk: false, message: failure instanceof Error ? failure.message : String(failure) };
    }

    this.mailboxOf(call.from).publish(JSON.stringify(reply));
  }

  async close(): Promise<void> {
    for (const stop of this.stops) {
      stop();
    }

    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error('This server is shutting down.'));
    }

    this.pending.clear();
    await Promise.all([
      this.deltas.flush(),
      this.notices.flush(),
      this.mailbox.flush(),
      ...[...this.otherMailboxes.values()].map((mailbox) => mailbox.flush())
    ]);
  }
}

/**
 * What the server running a chat holds of it (a run under way, an approval waiting: in no log yet), or nothing when no other server is
 * running it or it cannot be reached.
 */
export async function liveChatFrom(cluster: Cluster, leases: RunLeases, threadId: string): Promise<ChatSnapshot | undefined> {
  const holder = await leases.holderElsewhere(threadId);
  if (!holder) {
    return undefined;
  }

  // Asked outside the `try`, so that a caller with no user fails instead of reading as a server that cannot be reached.
  const ownerId = currentOwnerId();
  try {
    return (await cluster.call(holder, 'chat:snapshot', [threadId], ownerId)) as ChatSnapshot;
  } catch {
    return undefined;
  }
}
