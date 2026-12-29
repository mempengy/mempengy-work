import { col, defineSchema } from '@mempengy/feature-api/main';

/**
 * Declarative schema for the code-review feature.
 * Edit this file and run `npm run make:migration` to generate migration files in `packages/features/src/code-review/data/migrations/`.
 */
export const schema = defineSchema({
  review_sessions: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      source: col.string(64, { notNull: true }),
      title: col.text({ notNull: true }),
      repo_path: col.text(),
      host_id: col.string(191),
      repo_slug: col.text(),
      external_id: col.string(191),
      base_ref: col.text({ notNull: true }),
      head_ref: col.text({ notNull: true }),
      viewed_files: col.json({ notNull: true, default: '[]' }),
      updated_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'idx_review_sessions_updated', columns: ['updated_at'] }]
  },

  local_threads: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      session_id: col.string(191, { notNull: true }),
      file_path: col.string(512, { notNull: true }),
      side: col.string(32, { notNull: true }),
      line_start: col.integer({ notNull: true }),
      line_end: col.integer({ notNull: true }),
      resolved_at: col.bigint(),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'idx_local_threads_session', columns: ['session_id', 'file_path'] }]
  },

  local_comments: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      thread_id: col.string(191, { notNull: true }),
      author_kind: col.string(64, { notNull: true }),
      body: col.text({ notNull: true }),
      created_at: col.bigint({ notNull: true }),
      updated_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'idx_local_comments_thread', columns: ['thread_id', 'created_at'] }]
  },

  private_notes: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      session_id: col.string(191, { notNull: true }),
      remote_thread_id: col.string(191),
      parent_note_id: col.string(191),
      file_path: col.string(512, { notNull: true }),
      side: col.string(32, { notNull: true }),
      line: col.integer({ notNull: true }),
      role: col.string(64, { notNull: true }),
      severity: col.string(64),
      short_title: col.text(),
      body: col.text({ notNull: true }),
      suggested_reply: col.text(),
      dismissed_at: col.bigint(),
      created_at: col.bigint({ notNull: true })
    },
    indexes: [{ name: 'idx_private_notes_session', columns: ['session_id', 'file_path'] }]
  },

  review_runs: {
    columns: {
      id: col.string(191, { primaryKey: true }),
      session_id: col.string(191, { notNull: true }),
      status: col.string(64, { notNull: true }),
      summary: col.text({ notNull: true, default: '' }),
      error: col.text(),
      created_at: col.bigint({ notNull: true }),
      finished_at: col.bigint()
    },
    indexes: [{ name: 'idx_review_runs_session', columns: ['session_id', 'created_at'] }]
  }
});
