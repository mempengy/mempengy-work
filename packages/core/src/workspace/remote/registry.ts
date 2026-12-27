// The compute runtimes that may connect to this control plane, and who each belongs to. A runtime's credential is bound to one owner
// when it is issued; it opens the executor channel and nothing else, and only chats of that owner are sent to the runtime.
// Issued credentials live in memory for now: a join flow that keeps them in the database comes with the roles step.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { RemoteRuntime, type RemoteRuntimeOptions } from './client';
import type { Link } from './link';

export interface RuntimeRecord {
  runtimeId: string;
  ownerId: string;
  label: string;
}

const hashOf = (secret: string) => createHash('sha256').update(secret).digest();

export class RuntimeRegistry {
  private readonly records = new Map<string, RuntimeRecord & { secretHash: Buffer }>();
  private readonly runtimes = new Map<string, RemoteRuntime>();

  constructor(private readonly options: RemoteRuntimeOptions = {}) {}

  /** A new runtime for `ownerId`. The credential is shown once; only its hash is kept. */
  issue(ownerId: string, label: string): { runtimeId: string; credential: string } {
    const runtimeId = randomUUID();
    const secret = randomBytes(32).toString('base64url');
    this.records.set(runtimeId, { runtimeId, ownerId, label, secretHash: hashOf(secret) });
    this.runtimes.set(runtimeId, new RemoteRuntime(this.options));

    return { runtimeId, credential: `pgc_${runtimeId}.${secret}` };
  }

  revoke(runtimeId: string): void {
    this.records.delete(runtimeId);
    this.runtimes.get(runtimeId)?.close();
    this.runtimes.delete(runtimeId);
  }

  /** Who a credential belongs to, or null. Compares in constant time. */
  authenticate(credential: string | undefined): RuntimeRecord | null {
    const match = /^pgc_([0-9a-f-]{36})\.(.+)$/.exec(credential ?? '');
    const record = match ? this.records.get(match[1]) : undefined;
    if (!record || !match || !timingSafeEqual(record.secretHash, hashOf(match[2]))) {
      return null;
    }

    return { runtimeId: record.runtimeId, ownerId: record.ownerId, label: record.label };
  }

  /** Takes the connection a runtime opened, replacing an earlier one of the same runtime as after a reconnect. */
  accept(record: RuntimeRecord, link: Link): void {
    this.runtimes.get(record.runtimeId)?.attach(link);
  }

  /**
   * The runtime that serves this owner's chats: a connected one if there is one, otherwise one that is registered but offline. An owner
   * who has a runtime never falls back to this machine, so a dropped connection stops work instead of moving it onto the server.
   */
  runtimeFor(ownerId: string): RemoteRuntime | undefined {
    const owned = [...this.records.values()].filter((record) => record.ownerId === ownerId).map((record) => this.runtimes.get(record.runtimeId));

    return owned.find((runtime) => runtime?.isConnected) ?? owned[0];
  }

  /** Closes every connection, as when the server shuts down. */
  revokeAll(): void {
    for (const runtime of this.runtimes.values()) {
      runtime.close();
    }
  }

  list(ownerId: string): (RuntimeRecord & { isConnected: boolean })[] {
    return [...this.records.values()]
      .filter((record) => record.ownerId === ownerId)
      .map(({ runtimeId, label }) => ({ runtimeId, ownerId, label, isConnected: this.runtimes.get(runtimeId)?.isConnected ?? false }));
  }
}

/** What the HTTP server needs of the registry: who a credential belongs to, and where to hand the connection. */
export interface ComputeEndpoint {
  authenticate(credential: string | undefined): RuntimeRecord | null;
  accept(record: RuntimeRecord, link: Link): void;
}
