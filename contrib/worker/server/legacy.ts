import type { DatabaseSync } from 'node:sqlite';

/** Old installs kept their workers in the app's own database: moves the rows over once, so a worktree in use is not forgotten. */
export function moveLegacyWorkers(appDatabase: DatabaseSync, database: DatabaseSync) {
  const hasOld = appDatabase.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workers'`).get();
  const hasNew = database.prepare('SELECT 1 FROM workers LIMIT 1').get();
  if (!hasOld || hasNew) {
    return;
  }

  const insert = database.prepare(
    `INSERT OR IGNORE INTO workers (thread_id, parent_thread_id, name, branch, path, base_commit, status, summary, notified, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const row of appDatabase.prepare('SELECT * FROM workers').all() as Record<string, string | number>[]) {
    insert.run(row.thread_id, row.parent_thread_id, row.name, row.branch, row.path, row.base_commit, row.status, row.summary, row.notified, row.created_at);
  }
}
