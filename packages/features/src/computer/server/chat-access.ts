import type { FeatureDb } from '@mempengy/feature-api/main';

interface ChatAccessTable {
  thread_id: string;
  is_allowed: number;
  apps: string;
}

export interface ComputerDatabase {
  chat_access: ChatAccessTable;
}

interface CachedAccess {
  isAllowed: boolean;
  apps: string[];
}

function parseApps(raw: string | undefined): string[] {
  try {
    const apps: unknown = JSON.parse(raw ?? '[]');

    return Array.isArray(apps) ? apps.filter((app): app is string => typeof app === 'string') : [];
  } catch {
    return [];
  }
}

/** What the user allowed each chat: the computer for good, and the high-risk apps. Kept in the feature's own database via Kysely. */
export class ChatAccessStore {
  private readonly db;
  private readonly cache = new Map<string, CachedAccess>();
  private pending = Promise.resolve();
  private unwritten = 0;
  private failure: unknown;
  private readonly hydrated: Promise<void>;

  constructor(database: FeatureDb<ComputerDatabase>) {
    this.db = database.kysely;
    this.hydrated = this.hydrate();
    // A setup that fails before anything awaits this must not leave an unhandled rejection behind.
    this.hydrated.catch(() => undefined);
  }

  async hydrate(): Promise<void> {
    const rows = await this.db.selectFrom('chat_access').selectAll().execute();
    this.cache.clear();
    for (const row of rows) {
      this.cache.set(row.thread_id, { isAllowed: !!row.is_allowed, apps: parseApps(row.apps) });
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
    this.write(() =>
      this.db
        .insertInto('chat_access')
        .values({ thread_id: threadId, is_allowed: 1, apps: JSON.stringify(current.apps) })
        .onConflict((oc) => oc.column('thread_id').doUpdateSet({ is_allowed: 1 }))
        .execute()
    );
  }

  apps(threadId: string): string[] {
    return [...(this.cache.get(threadId)?.apps ?? [])];
  }

  allowApps(threadId: string, apps: string[]): void {
    const current = this.cache.get(threadId) ?? { isAllowed: false, apps: [] };
    const merged = [...new Set([...current.apps, ...apps])];
    this.cache.set(threadId, { ...current, apps: merged });
    const serialized = JSON.stringify(merged);
    this.write(() =>
      this.db
        .insertInto('chat_access')
        .values({ thread_id: threadId, is_allowed: current.isAllowed ? 1 : 0, apps: serialized })
        .onConflict((oc) => oc.column('thread_id').doUpdateSet({ apps: serialized }))
        .execute()
    );
  }

  async forget(threadId: string) {
    this.cache.delete(threadId);
    this.write(() => this.db.deleteFrom('chat_access').where('thread_id', '=', threadId).execute());
    await this.flush();
  }

  /** Removes what belongs to a chat that is gone. */
  async sweep(liveChatIds: ReadonlySet<string>) {
    for (const threadId of [...this.cache.keys()]) {
      if (!liveChatIds.has(threadId)) {
        await this.forget(threadId);
      }
    }
  }
}
