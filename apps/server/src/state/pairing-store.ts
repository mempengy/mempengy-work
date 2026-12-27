export interface PairingEntry {
  /** Epoch milliseconds. */
  expiresAt: number;
  /** PKCE challenge, when the client sent one. */
  challenge?: string;
  /** The session that asked for the code. A paired device gets the same user. */
  sessionId?: string;
}

/**
 * Where short-lived, single-use pairing codes live. A shared implementation lets a code created on one replica be
 * exchanged on another. `take` must be atomic: two concurrent calls for one code never both succeed.
 */
export interface PairingStore {
  /** Drops expired entries, then stores the code. Returns false, storing nothing, when `limit` live entries already exist. */
  add(code: string, entry: PairingEntry, options: { now: number; limit: number }): Promise<boolean>;
  /** Removes and returns the entry. A code can be taken once. */
  take(code: string): Promise<PairingEntry | undefined>;
}

export class InMemoryPairingStore implements PairingStore {
  private readonly entries = new Map<string, PairingEntry>();

  async add(code: string, entry: PairingEntry, options: { now: number; limit: number }): Promise<boolean> {
    for (const [existing, { expiresAt }] of this.entries) {
      if (expiresAt <= options.now) {
        this.entries.delete(existing);
      }
    }

    if (this.entries.size >= options.limit) {
      return false;
    }

    this.entries.set(code, entry);

    return true;
  }

  async take(code: string): Promise<PairingEntry | undefined> {
    const entry = this.entries.get(code);
    this.entries.delete(code);

    return entry;
  }
}
