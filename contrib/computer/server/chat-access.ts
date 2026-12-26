import type { DatabaseSync } from 'node:sqlite';
import { createFeatureKysely } from '../../../src/feature-api/main';

interface ChatAccessTable {
  thread_id: string;
  is_allowed: number;
  apps: string;
}

interface ComputerDatabase {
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
  private readonly hydrated: Promise<void>;

  constructor(database: DatabaseSync) {
    this.db = createFeatureKysely<ComputerDatabase>(database);
    // Load existing rows synchronously-enough for startup via hydrate(), and keep the promise for async callers/tests.
    this.hydrated = this.hydrate();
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

  isAllowed(threadId: string): boolean {
    return !!this.cache.get(threadId)?.isAllowed;
  }

  allow(threadId: string): void {
    const current = this.cache.get(threadId) ?? { isAllowed: false, apps: [] };
    this.cache.set(threadId, { ...current, isAllowed: true });
    void this.db
      .insertInto('chat_access')
      .values({ thread_id: threadId, is_allowed: 1, apps: JSON.stringify(current.apps) })
      .onConflict((oc) => oc.column('thread_id').doUpdateSet({ is_allowed: 1 }))
      .execute();
  }

  apps(threadId: string): string[] {
    return [...(this.cache.get(threadId)?.apps ?? [])];
  }

  allowApps(threadId: string, apps: string[]): void {
    const current = this.cache.get(threadId) ?? { isAllowed: false, apps: [] };
    const merged = [...new Set([...current.apps, ...apps])];
    this.cache.set(threadId, { ...current, apps: merged });
    const serialized = JSON.stringify(merged);
    void this.db
      .insertInto('chat_access')
      .values({ thread_id: threadId, is_allowed: current.isAllowed ? 1 : 0, apps: serialized })
      .onConflict((oc) => oc.column('thread_id').doUpdateSet({ apps: serialized }))
      .execute();
  }

  forget(threadId: string): void {
    this.cache.delete(threadId);
    void this.db.deleteFrom('chat_access').where('thread_id', '=', threadId).execute();
  }

  /** Removes what belongs to a chat that is gone. */
  sweep(liveChatIds: ReadonlySet<string>): void {
    for (const threadId of [...this.cache.keys()]) {
      if (!liveChatIds.has(threadId)) {
        this.forget(threadId);
      }
    }
  }
}
