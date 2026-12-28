/**
 * Where a session's lent providers and the models they list live, keyed by session generation. The lent key is not here: it travels
 * with each message and lives with its turn (`TurnKeys`), so it is never written anywhere.
 * Synchronous and in memory. With several replicas, the client lists its models again on the replica it reaches. An interface still
 * keeps that decision in one place.
 */
export interface KeyStore<Entry> {
  getEntry(generation: string, sourceId: string): Entry | undefined;
  setEntry(generation: string, sourceId: string, entry: Entry): void;
  deleteEntry(generation: string, sourceId: string): void;
  entriesFor(generation: string): Entry[];
  /** Forgets everything for one session generation. */
  removeSession(generation: string): void;
  clear(): void;
}

export class InMemoryKeyStore<Entry> implements KeyStore<Entry> {
  private readonly entries = new Map<string, Map<string, Entry>>();

  getEntry(generation: string, sourceId: string): Entry | undefined {
    return this.entries.get(generation)?.get(sourceId);
  }

  setEntry(generation: string, sourceId: string, entry: Entry): void {
    let sessionEntries = this.entries.get(generation);
    if (!sessionEntries) {
      sessionEntries = new Map();
      this.entries.set(generation, sessionEntries);
    }

    sessionEntries.set(sourceId, entry);
  }

  deleteEntry(generation: string, sourceId: string): void {
    this.entries.get(generation)?.delete(sourceId);
  }

  entriesFor(generation: string): Entry[] {
    return [...(this.entries.get(generation)?.values() ?? [])];
  }

  removeSession(generation: string): void {
    this.entries.delete(generation);
  }

  clear(): void {
    this.entries.clear();
  }
}
