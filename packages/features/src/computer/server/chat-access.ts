import type { ComputerData } from '../data/operations';

interface CachedAccess {
  isAllowed: boolean;
  apps: string[];
}

/** What the user allowed each chat: the computer for good, and the high-risk apps. Kept by the feature's data half, with a copy here to answer at once. */
export class ChatAccessStore {
  private readonly cache = new Map<string, CachedAccess>();
  private pending = Promise.resolve();
  private unwritten = 0;
  private failure: unknown;
  private readonly hydrated: Promise<void>;

  constructor(private readonly kept: ComputerData) {
    this.hydrated = this.hydrate();
    // A setup that fails before anything awaits this must not leave an unhandled rejection behind.
    this.hydrated.catch(() => undefined);
  }

  async hydrate(): Promise<void> {
    const grants = await this.kept.access.list();
    this.cache.clear();
    for (const { threadId, isAllowed, apps } of grants) {
      this.cache.set(threadId, { isAllowed, apps });
    }
  }

  whenReady(): Promise<void> {
    return this.hydrated;
  }

  /** Whether an answer of the user's is still on its way to the database. */
  get hasPendingWrites(): boolean {
    return this.unwritten > 0;
  }

  private write(work: () => Promise<unknown>) {
    this.unwritten++;
    this.pending = this.pending
      .then(async () => {
        await work();
      })
      .catch((error) => {
        this.failure = error;
      })
      .finally(() => {
        this.unwritten--;
      });
  }

  async flush() {
    await this.pending;
    if (this.failure) {
      throw this.failure;
    }
  }

  isAllowed(threadId: string): boolean {
    return !!this.cache.get(threadId)?.isAllowed;
  }

  allow(threadId: string): void {
    const current = this.cache.get(threadId) ?? { isAllowed: false, apps: [] };
    this.cache.set(threadId, { ...current, isAllowed: true });
    this.write(() => this.kept.access.allow(threadId));
  }

  apps(threadId: string): string[] {
    return [...(this.cache.get(threadId)?.apps ?? [])];
  }

  allowApps(threadId: string, apps: string[]): void {
    const current = this.cache.get(threadId) ?? { isAllowed: false, apps: [] };
    this.cache.set(threadId, { ...current, apps: [...new Set([...current.apps, ...apps])] });
    this.write(() => this.kept.access.allowApps(threadId, apps));
  }

  async forget(threadId: string) {
    this.cache.delete(threadId);
    this.write(() => this.kept.access.forget([threadId]));
    await this.flush();
  }

  /** Removes what belongs to a chat that is gone. */
  async sweep(liveChatIds: ReadonlySet<string>) {
    const gone = [...this.cache.keys()].filter((threadId) => !liveChatIds.has(threadId));
    if (!gone.length) {
      return;
    }

    for (const threadId of gone) {
      this.cache.delete(threadId);
    }

    this.write(() => this.kept.access.forget(gone));
    await this.flush();
  }
}
