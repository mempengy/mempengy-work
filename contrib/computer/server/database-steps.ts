/** The computer feature's own database: what each chat was allowed. Each step runs once, in order, and is never edited after release. */
export const COMPUTER_STEPS: readonly string[] = [
  `CREATE TABLE chat_access (
    thread_id TEXT PRIMARY KEY,
    is_allowed INTEGER NOT NULL DEFAULT 0,
    apps TEXT NOT NULL DEFAULT '[]'
  )`
];
