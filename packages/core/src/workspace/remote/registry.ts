// The compute runtimes that may connect to this control plane, and who each belongs to. A runtime's credential is bound to one owner
// (and optionally one workspace) when it is issued; it opens the executor channel and nothing else, and only the chats of that owner
// (and workspace) are sent to the runtime. The records live in a `RuntimeStore`; the registry keeps a copy so routing, which is called
// for every operation, never waits on the store.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { RemoteRuntime, type RemoteRuntimeOptions } from './client';
import type { Link } from './link';

export interface RuntimeRecord {
  runtimeId: string;
  ownerId: string;
  /** The workspace this runtime serves, or empty for all of the owner's workspaces. */
  workspaceId: string;
  label: string;
}

export interface StoredRuntime extends RuntimeRecord {
  secretHash: string;
  createdAt: number;
  lastSeenAt: number | null;
}

export interface RuntimeSummary extends RuntimeRecord {
  isConnected: boolean;
  createdAt: number;
  lastSeenAt: number | null;
}

/** Where runtime records are kept. */
export interface RuntimeStore {
  insert(runtime: StoredRuntime): Promise<void>;
  /** By id, whoever the owner is: the door is opened before anyone has signed in as a user. */
  find(runtimeId: string): Promise<StoredRuntime | null>;
  remove(runtimeId: string, ownerId: string): Promise<boolean>;
  /** Every runtime of every owner, for the routing copy. */
  all(): Promise<StoredRuntime[]>;
  touch(runtimeId: string, at: number): Promise<void>;
}

export function createMemoryRuntimeStore(): RuntimeStore {
  const rows = new Map<string, StoredRuntime>();

  return {
    insert: async (runtime) => void rows.set(runtime.runtimeId, runtime),
    find: async (runtimeId) => rows.get(runtimeId) ?? null,
    remove: async (runtimeId, ownerId) => rows.get(runtimeId)?.ownerId === ownerId && rows.delete(runtimeId),
    all: async () => [...rows.values()],
    touch: async (runtimeId, at) => {
      const row = rows.get(runtimeId);
      if (row) {
        row.lastSeenAt = at;
      }
    }
  };
}

const hashOf = (secret: string) => createHash('sha256').update(secret).digest('hex');

export class RuntimeRegistry {
  private readonly records = new Map<string, StoredRuntime>();
  private readonly runtimes = new Map<string, RemoteRuntime>();

  constructor(
    private readonly options: RemoteRuntimeOptions = {},
    private readonly store: RuntimeStore = createMemoryRuntimeStore()
  ) {}

  /** Reads the saved runtimes. Called once at start, so an owner's runtimes are known before their runtime has reconnected. */
  async load(): Promise<void> {
    for (const record of await this.store.all()) {
      this.remember(record);
    }
  }

  private eventListener: ((runtime: RemoteRuntime, record: RuntimeRecord, channel: string, payload: unknown) => void) | null = null;

  /** Hears what any runtime reports on its own. One listener: the server's own jobs view. */
  onEvent(listener: (runtime: RemoteRuntime, record: RuntimeRecord, channel: string, payload: unknown) => void): void {
    this.eventListener = listener;
  }

  private gaveUpListener: ((chatIds: string[]) => void) | null = null;

  /** Told which chats lost a computer mid-request, for any runtime. One listener: the server's runs. */
  onGaveUp(listener: (chatIds: string[]) => void): void {
    this.gaveUpListener = listener;
  }

  private remember(record: StoredRuntime): void {
    this.records.set(record.runtimeId, record);
    if (!this.runtimes.has(record.runtimeId)) {
      const runtime = new RemoteRuntime(this.options);
      runtime.onEvent((channel, payload) => this.eventListener?.(runtime, this.records.get(record.runtimeId) ?? record, channel, payload));
      runtime.onGaveUp((chatIds) => this.gaveUpListener?.(chatIds));
      this.runtimes.set(record.runtimeId, runtime);
    }
  }

  /** A new runtime for `ownerId`. The credential is shown once; only its hash is kept. */
  async issue(ownerId: string, label: string, workspaceId = ''): Promise<{ runtimeId: string; credential: string }> {
    const runtimeId = randomUUID();
    const secret = randomBytes(32).toString('base64url');
    const record: StoredRuntime = { runtimeId, ownerId, workspaceId, label, secretHash: hashOf(secret), createdAt: Date.now(), lastSeenAt: null };
    await this.store.insert(record);
    this.remember(record);

    return { runtimeId, credential: `pgc_${runtimeId}.${secret}` };
  }

  /** Removes a runtime of `ownerId`: its credential stops working and its connection is closed. False when the owner has no such runtime. */
  async revoke(runtimeId: string, ownerId: string): Promise<boolean> {
    if (!(await this.store.remove(runtimeId, ownerId))) {
      return false;
    }

    this.records.delete(runtimeId);
    this.runtimes.get(runtimeId)?.close();
    this.runtimes.delete(runtimeId);

    return true;
  }

  /** Who a credential belongs to, or null. Looked up in the store, so a runtime revoked on another server is refused too. Compares in constant time. */
  async authenticate(credential: string | undefined): Promise<RuntimeRecord | null> {
    const match = /^pgc_([0-9a-f-]{36})\.(.+)$/.exec(credential ?? '');
    const record = match ? await this.store.find(match[1]) : null;
    if (!record || !match) {
      return null;
    }

    const given = Buffer.from(hashOf(match[2]));
    const kept = Buffer.from(record.secretHash);
    if (given.length !== kept.length || !timingSafeEqual(given, kept)) {
      return null;
    }

    this.remember(record);

    return { runtimeId: record.runtimeId, ownerId: record.ownerId, workspaceId: record.workspaceId, label: record.label };
  }

  /** Takes the connection a runtime opened, replacing an earlier one of the same runtime as after a reconnect. */
  accept(record: RuntimeRecord, link: Link): void {
    this.runtimes.get(record.runtimeId)?.attach(link);
    void this.store.touch(record.runtimeId, Date.now()).catch(() => undefined);
  }

  /**
   * The runtime that serves this owner's chats in this workspace: one bound to the workspace first, then one that serves all of the
   * owner's workspaces; a connected one over an offline one. An owner who has a matching runtime never falls back to this machine, so a
   * dropped connection stops work instead of moving it onto the server. With none matching, the server's own machine serves.
   */
  runtimeFor(ownerId: string, workspaceId = ''): RemoteRuntime | undefined {
    const matching = [...this.records.values()].filter(
      (record) => record.ownerId === ownerId && (record.workspaceId === '' || record.workspaceId === workspaceId)
    );
    const rank = (record: StoredRuntime) => (record.workspaceId === '' ? 0 : 2) + (this.runtimes.get(record.runtimeId)?.isConnected ? 4 : 0);
    const best = matching.sort((first, second) => rank(second) - rank(first))[0];

    return best ? this.runtimes.get(best.runtimeId) : undefined;
  }

  /** Closes every connection, as when the server shuts down. */
  revokeAll(): void {
    for (const runtime of this.runtimes.values()) {
      runtime.close();
    }
  }

  list(ownerId: string): RuntimeSummary[] {
    return [...this.records.values()]
      .filter((record) => record.ownerId === ownerId)
      .map(({ runtimeId, workspaceId, label, createdAt, lastSeenAt }) => ({
        runtimeId,
        ownerId,
        workspaceId,
        label,
        createdAt,
        lastSeenAt,
        isConnected: this.runtimes.get(runtimeId)?.isConnected ?? false
      }));
  }
}

/** What the HTTP server needs of the registry: who a credential belongs to, and where to hand the connection. */
export interface ComputeEndpoint {
  authenticate(credential: string | undefined): Promise<RuntimeRecord | null>;
  accept(record: RuntimeRecord, link: Link): void;
}
