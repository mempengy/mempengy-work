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
  /** The server process the computer is connected to, or empty when it is not. Set by the registry, read by every server on the database. */
  nodeId?: string;
  /** Where projects live on the computer, as it last said. Kept so every server knows it, and so it stays while the computer is away. */
  workspaceRoot?: string;
}

export interface RuntimeSummary extends RuntimeRecord {
  isConnected: boolean;
  createdAt: number;
  lastSeenAt: number | null;
}

/** A join token as kept: who it is for, when it stops working, and a hash of its secret. */
export interface StoredJoinToken {
  tokenId: string;
  ownerId: string;
  workspaceId: string;
  label: string;
  secretHash: string;
  expiresAt: number;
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
  /** Records which server process the computer is connected to. */
  setNode(runtimeId: string, nodeId: string, workspaceRoot?: string): Promise<void>;
  /** Clears the connection of one computer, or of every computer of that server process, when it is still recorded as that process's. */
  clearNode(nodeId: string, runtimeId?: string): Promise<void>;
  putToken(token: StoredJoinToken): Promise<void>;
  /** Removes the token and returns it, once: of two takers at the same moment, one gets it and the other gets null. */
  takeToken(tokenId: string): Promise<StoredJoinToken | null>;
}

export function createMemoryRuntimeStore(): RuntimeStore {
  const rows = new Map<string, StoredRuntime>();
  const tokens = new Map<string, StoredJoinToken>();

  return {
    putToken: async (token) => void tokens.set(token.tokenId, token),
    takeToken: async (tokenId) => {
      const token = tokens.get(tokenId) ?? null;
      tokens.delete(tokenId);

      return token;
    },
    insert: async (runtime) => void rows.set(runtime.runtimeId, runtime),
    find: async (runtimeId) => rows.get(runtimeId) ?? null,
    remove: async (runtimeId, ownerId) => rows.get(runtimeId)?.ownerId === ownerId && rows.delete(runtimeId),
    all: async () => [...rows.values()],
    touch: async (runtimeId, at) => {
      const row = rows.get(runtimeId);
      if (row) {
        row.lastSeenAt = at;
      }
    },
    setNode: async (runtimeId, nodeId, workspaceRoot) => {
      const row = rows.get(runtimeId);
      if (row) {
        row.nodeId = nodeId;
        row.workspaceRoot = workspaceRoot || row.workspaceRoot;
      }
    },
    clearNode: async (nodeId, runtimeId) => {
      for (const row of rows.values()) {
        if (row.nodeId === nodeId && (!runtimeId || row.runtimeId === runtimeId)) {
          row.nodeId = '';
        }
      }
    }
  };
}

const hashOf = (secret: string) => createHash('sha256').update(secret).digest('hex');

/** The label of a computer the server started itself. It is not coming back once it stops (the next start is a new one), so its record goes. */
export const STARTED_LABEL = 'Started for this project';

export class RuntimeRegistry {
  /** How long a started computer may be gone before its record is removed, so its place counts again and the next call starts a new one. */
  startedGraceMs = 120_000;
  private readonly leaving = new Map<string, ReturnType<typeof setTimeout>>();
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

  isManaged = false;
  onRetire?: (record: RuntimeRecord) => Promise<void>;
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
    if (this.isManaged && record.label !== STARTED_LABEL) {
      return;
    }
    this.records.set(record.runtimeId, record);
    if (!this.runtimes.has(record.runtimeId)) {
      const runtime = new RemoteRuntime(this.options);
      if (this.isManaged) {
        runtime.expectedRuntimeId = record.runtimeId;
      }
      runtime.ownerId = record.ownerId;
      runtime.onEvent((channel, payload) => {
        if (channel === 'idle' && record.label === STARTED_LABEL) {
          void this.revoke(record.runtimeId, record.ownerId).catch(() => undefined);
          return;
        }
        this.eventListener?.(runtime, this.records.get(record.runtimeId) ?? record, channel, payload);
      });
      runtime.onGaveUp((chatIds) => this.gaveUpListener?.(chatIds));
      runtime.onConnectionChange((isConnected) => {
        const current = this.records.get(record.runtimeId);
        if (isConnected && current && runtime.workspaceRoot) {
          current.workspaceRoot = runtime.workspaceRoot;
        }

        this.watchStarted(record.runtimeId, isConnected);
        const saved = isConnected
          ? this.store.setNode(record.runtimeId, this.nodeId, runtime.workspaceRoot ?? undefined)
          : this.store.clearNode(this.nodeId, record.runtimeId);
        void saved.then(this.announce, () => undefined);
      });
      this.runtimes.set(record.runtimeId, runtime);
      this.watchStarted(record.runtimeId, false);
    }
  }

  /** A started computer that stays away for the grace time is forgotten, unless another server holds its connection. */
  private watchStarted(runtimeId: string, isConnected: boolean): void {
    clearTimeout(this.leaving.get(runtimeId));
    this.leaving.delete(runtimeId);
    const record = this.records.get(runtimeId);
    if (isConnected || record?.label !== STARTED_LABEL) {
      return;
    }

    const timer = setTimeout(() => {
      this.leaving.delete(runtimeId);
      const current = this.records.get(runtimeId);
      const isElsewhere = !!current?.nodeId && current.nodeId !== this.nodeId;
      if (current && !this.runtimes.get(runtimeId)?.isConnected && !isElsewhere) {
        void this.revoke(runtimeId, current.ownerId).then(this.announce, () => undefined);
      }
    }, this.startedGraceMs);
    timer.unref();
    this.leaving.set(runtimeId, timer);
  }

  /** A new runtime for `ownerId`. The credential is shown once; only its hash is kept. */
  async issue(ownerId: string, label: string, workspaceId = '', runtimeId: string = randomUUID()): Promise<{ runtimeId: string; credential: string }> {
    const secret = randomBytes(32).toString('base64url');
    const record: StoredRuntime = { runtimeId, ownerId, workspaceId, label, secretHash: hashOf(secret), createdAt: Date.now(), lastSeenAt: null };
    await this.store.insert(record);
    this.remember(record);

    return { runtimeId, credential: `pgc_${runtimeId}.${secret}` };
  }

  /**
   * A single-use token a person gives a computer so it can join, instead of a long-lived credential. It stops working after `ttlMs`
   * (a quarter of an hour by default) or at its first use.
   */
  async issueJoinToken(
    ownerId: string,
    label: string,
    workspaceId = '',
    ttlMs = 15 * 60_000,
    tokenId = randomUUID()
  ): Promise<{ token: string; expiresAt: number }> {
    const secret = randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + ttlMs;
    await this.store.putToken({ tokenId, ownerId, workspaceId, label, secretHash: hashOf(secret), expiresAt });

    return { token: `pgj_${tokenId}.${secret}`, expiresAt };
  }

  /** Turns a join token into a runtime and its credential. Null for a token that is wrong, used, or out of time; the same for all three. */
  async redeemJoinToken(token: string | undefined): Promise<{ runtimeId: string; credential: string } | null> {
    const match = /^pgj_([0-9a-f-]{36})\.(.+)$/.exec(token ?? '');
    const kept = match ? await this.store.takeToken(match[1]) : null;
    if (!kept || !match || (this.isManaged && kept.label !== STARTED_LABEL)) {
      return null;
    }

    const given = Buffer.from(hashOf(match[2]));
    const expected = Buffer.from(kept.secretHash);
    if (given.length !== expected.length || !timingSafeEqual(given, expected) || kept.expiresAt <= Date.now()) {
      return null;
    }

    return this.issue(kept.ownerId, kept.label, kept.workspaceId, kept.label === STARTED_LABEL ? kept.tokenId : undefined);
  }

  /** Removes a runtime of `ownerId`: its credential stops working and its connection is closed. False when the owner has no such runtime. */
  async revoke(runtimeId: string, ownerId: string): Promise<boolean> {
    if (!(await this.store.remove(runtimeId, ownerId))) {
      return false;
    }

    const record = this.records.get(runtimeId);
    this.records.delete(runtimeId);
    this.runtimes.get(runtimeId)?.close();
    this.runtimes.delete(runtimeId);
    if (record?.label === STARTED_LABEL) {
      await this.onRetire?.(record);
    }

    return true;
  }

  /** Who a credential belongs to, or null. Looked up in the store, so a runtime revoked on another server is refused too. Compares in constant time. */
  async authenticate(credential: string | undefined): Promise<RuntimeRecord | null> {
    const match = /^pgc_([0-9a-f-]{36})\.(.+)$/.exec(credential ?? '');
    const record = match ? await this.store.find(match[1]) : null;
    if (!record || !match || (this.isManaged && record.label !== STARTED_LABEL)) {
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

  private nodeId = '';
  private announce: () => void = () => undefined;

  /**
   * Says which server process this is, so the database records which one each computer is connected to, and how to tell the other
   * servers when that changes. Clears what an earlier run of this process left behind.
   */
  async bindNode(nodeId: string, announce: () => void): Promise<void> {
    this.nodeId = nodeId;
    this.announce = announce;
    await this.store.clearNode(nodeId);
  }

  /** Reads the records again: another server added, removed or connected a computer. */
  async refresh(): Promise<void> {
    const stored = await this.store.all();
    const kept = new Set(stored.map((record) => record.runtimeId));
    for (const record of stored) {
      this.remember(record);
    }

    for (const runtimeId of [...this.records.keys()]) {
      if (!kept.has(runtimeId)) {
        this.records.delete(runtimeId);
        this.runtimes.get(runtimeId)?.close();
        this.runtimes.delete(runtimeId);
      }
    }
  }

  /**
   * The server process that holds the connection of the computer that serves this owner's chats, when it is not this one: a run of such
   * a chat must start there, since the connection is there. Chooses the computer the way `runtimeFor` does.
   */
  nodeFor(ownerId: string, workspaceId = ''): string | undefined {
    const isConnected = (record: StoredRuntime) => !!this.runtimes.get(record.runtimeId)?.isConnected || (!!record.nodeId && record.nodeId !== this.nodeId);
    const matching = [...this.records.values()].filter(
      (record) => record.ownerId === ownerId && ((record.workspaceId === '' && record.label !== STARTED_LABEL) || record.workspaceId === workspaceId)
    );
    const rank = (record: StoredRuntime) => (record.workspaceId === '' ? 0 : 2) + (isConnected(record) ? 4 : 0);
    const best = matching.sort((first, second) => rank(second) - rank(first))[0];

    return best && !this.runtimes.get(best.runtimeId)?.isConnected && best.nodeId && best.nodeId !== this.nodeId ? best.nodeId : undefined;
  }

  /**
   * The runtime that serves this owner's chats in this workspace: one bound to the workspace first, then one that serves all of the
   * owner's workspaces; a connected one over an offline one. An owner who has a matching runtime never falls back to this machine, so a
   * dropped connection stops work instead of moving it onto the server. With none matching, the server's own machine serves.
   */
  runtimeFor(ownerId: string, workspaceId = ''): RemoteRuntime | undefined {
    const matching = [...this.records.values()].filter(
      (record) => record.ownerId === ownerId && ((record.workspaceId === '' && record.label !== STARTED_LABEL) || record.workspaceId === workspaceId)
    );
    const rank = (record: StoredRuntime) => (record.workspaceId === '' ? 0 : 2) + (this.runtimes.get(record.runtimeId)?.isConnected ? 4 : 0);
    const best = matching.sort((first, second) => rank(second) - rank(first))[0];

    return best ? this.runtimes.get(best.runtimeId) : undefined;
  }

  /** Whether the computer that serves this owner's chats in this workspace is one the server started for them, not one they joined themselves. */
  isStartedFor(ownerId: string, workspaceId = ''): boolean {
    const matching = [...this.records.values()].filter(
      (record) => record.ownerId === ownerId && ((record.workspaceId === '' && record.label !== STARTED_LABEL) || record.workspaceId === workspaceId)
    );
    const rank = (record: StoredRuntime) => (record.workspaceId === '' ? 0 : 2) + (this.runtimes.get(record.runtimeId)?.isConnected ? 4 : 0);

    return matching.sort((first, second) => rank(second) - rank(first))[0]?.label === STARTED_LABEL;
  }

  /**
   * The folder on the computer where this owner's projects live in this workspace, when a computer is known (connected or not: the folder
   * stays where it was while the computer is away). Chooses the computer the way `runtimeFor` does.
   */
  workspaceRootFor(ownerId: string, workspaceId = ''): string | undefined {
    const matching = [...this.records.values()].filter(
      (record) =>
        record.ownerId === ownerId &&
        ((record.workspaceId === '' && record.label !== STARTED_LABEL) || record.workspaceId === workspaceId) &&
        !!record.workspaceRoot
    );
    const rank = (record: StoredRuntime) => (record.workspaceId === '' ? 0 : 2) + (this.runtimes.get(record.runtimeId)?.isConnected ? 4 : 0);

    return matching.sort((first, second) => rank(second) - rank(first))[0]?.workspaceRoot;
  }

  /** Tells this owner's connected computers to look again at whether the server has credentials for them: after one is added or removed. */
  async refreshEgress(ownerId: string): Promise<void> {
    await Promise.all(
      [...this.records.values()].filter((record) => record.ownerId === ownerId).map((record) => this.runtimes.get(record.runtimeId)?.sendConfig())
    );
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
        isConnected: (this.runtimes.get(runtimeId)?.isConnected ?? false) || !!this.records.get(runtimeId)?.nodeId
      }));
  }
}

/** What the HTTP server needs of the registry: who a credential belongs to, and where to hand the connection. */
export interface ComputeEndpoint {
  /** A computer's first contact: a join token for a runtime credential. */
  redeemJoinToken(token: string | undefined): Promise<{ runtimeId: string; credential: string } | null>;
  authenticate(credential: string | undefined): Promise<RuntimeRecord | null>;
  accept(record: RuntimeRecord, link: Link): void;
}
