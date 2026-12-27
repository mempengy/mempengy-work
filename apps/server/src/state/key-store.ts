/**
 * Where a session's shared API keys, selected model and model variants live, keyed by session generation.
 * Unlike the other stores this one is synchronous and is meant to stay in memory: a BYOK key must never be written to a database.
 * With several replicas, a run that needs a key is pinned to the replica holding the client's socket, or the client re-sends the key.
 * An interface still keeps that decision in one place.
 */
export interface KeyStore<Entry> {
  getEntry(generation: string, sourceId: string): Entry | undefined;
  setEntry(generation: string, sourceId: string, entry: Entry): void;
  deleteEntry(generation: string, sourceId: string): void;
  entriesFor(generation: string): Entry[];
  getSelected(generation: string): string | undefined;
  setSelected(generation: string, modelRef: string): void;
  deleteSelected(generation: string): void;
  getVariants(generation: string): Record<string, string> | undefined;
  setVariants(generation: string, variants: Record<string, string>): void;
  /** Forgets everything for one session generation. */
  removeSession(generation: string): void;
  clear(): void;
}

export class InMemoryKeyStore<Entry> implements KeyStore<Entry> {
  private readonly entries = new Map<string, Map<string, Entry>>();
  private readonly selected = new Map<string, string>();
  private readonly variants = new Map<string, Record<string, string>>();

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

  getSelected(generation: string): string | undefined {
    return this.selected.get(generation);
  }

  setSelected(generation: string, modelRef: string): void {
    this.selected.set(generation, modelRef);
  }

  deleteSelected(generation: string): void {
    this.selected.delete(generation);
  }

  getVariants(generation: string): Record<string, string> | undefined {
    return this.variants.get(generation);
  }

  setVariants(generation: string, variants: Record<string, string>): void {
    this.variants.set(generation, variants);
  }

  removeSession(generation: string): void {
    this.entries.delete(generation);
    this.selected.delete(generation);
    this.variants.delete(generation);
  }

  clear(): void {
    this.entries.clear();
    this.selected.clear();
    this.variants.clear();
  }
}
