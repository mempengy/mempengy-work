import type { DatabaseSync } from 'node:sqlite';

/** What the user allowed each chat: the computer for good, and the high-risk apps. Kept in the feature's own database. */
export class ChatAccessStore {
  constructor(private database: DatabaseSync) {}

  isAllowed(threadId: string): boolean {
    const row = this.database.prepare('SELECT is_allowed FROM chat_access WHERE thread_id = ?').get(threadId) as { is_allowed: number } | undefined;

    return !!row?.is_allowed;
  }

  allow(threadId: string): void {
    this.database.prepare('INSERT INTO chat_access (thread_id, is_allowed) VALUES (?, 1) ON CONFLICT (thread_id) DO UPDATE SET is_allowed = 1').run(threadId);
  }

  apps(threadId: string): string[] {
    const row = this.database.prepare('SELECT apps FROM chat_access WHERE thread_id = ?').get(threadId) as { apps: string } | undefined;
    try {
      const apps: unknown = JSON.parse(row?.apps ?? '[]');

      return Array.isArray(apps) ? apps.filter((app): app is string => typeof app === 'string') : [];
    } catch {
      return [];
    }
  }

  allowApps(threadId: string, apps: string[]): void {
    const all = JSON.stringify([...new Set([...this.apps(threadId), ...apps])]);
    this.database
      .prepare('INSERT INTO chat_access (thread_id, apps) VALUES (?, ?) ON CONFLICT (thread_id) DO UPDATE SET apps = excluded.apps')
      .run(threadId, all);
  }

  forget(threadId: string): void {
    this.database.prepare('DELETE FROM chat_access WHERE thread_id = ?').run(threadId);
  }

  /** Removes what belongs to a chat that is gone. */
  sweep(liveChatIds: ReadonlySet<string>): void {
    for (const { thread_id: threadId } of this.database.prepare('SELECT thread_id FROM chat_access').all() as { thread_id: string }[]) {
      if (!liveChatIds.has(threadId)) {
        this.forget(threadId);
      }
    }
  }
}
