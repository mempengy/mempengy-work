/** The workers' own database. Each step runs once, in order, and is never edited after release. */
export const WORKER_STEPS: readonly string[] = [
  `CREATE TABLE workers (
    thread_id TEXT PRIMARY KEY,
    parent_thread_id TEXT NOT NULL,
    name TEXT NOT NULL,
    branch TEXT NOT NULL,
    path TEXT NOT NULL,
    base_commit TEXT NOT NULL,
    status TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    notified INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX workers_parent ON workers (parent_thread_id)`
];
