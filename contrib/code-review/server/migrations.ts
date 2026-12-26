import type { Compilable, Kysely } from 'kysely';
import { createSqliteCompilerDb } from '../../../src/feature-api/main';

function codeReviewBuilders(db: Kysely<unknown>): Compilable<unknown>[] {
  return [
    db.schema
      .createTable('review_sessions')
      .ifNotExists()
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('source', 'text', (col) => col.notNull())
      .addColumn('title', 'text', (col) => col.notNull())
      .addColumn('repo_path', 'text')
      .addColumn('host_id', 'text')
      .addColumn('repo_slug', 'text')
      .addColumn('external_id', 'text')
      .addColumn('base_ref', 'text', (col) => col.notNull())
      .addColumn('head_ref', 'text', (col) => col.notNull())
      .addColumn('viewed_files', 'text', (col) => col.notNull().defaultTo('[]'))
      .addColumn('updated_at', 'bigint', (col) => col.notNull()),

    db.schema.createIndex('idx_review_sessions_updated').ifNotExists().on('review_sessions').column('updated_at'),

    db.schema
      .createTable('local_threads')
      .ifNotExists()
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('session_id', 'text', (col) => col.notNull())
      .addColumn('file_path', 'text', (col) => col.notNull())
      .addColumn('side', 'text', (col) => col.notNull())
      .addColumn('line_start', 'integer', (col) => col.notNull())
      .addColumn('line_end', 'integer', (col) => col.notNull())
      .addColumn('resolved_at', 'bigint')
      .addColumn('created_at', 'bigint', (col) => col.notNull()),

    db.schema.createIndex('idx_local_threads_session').ifNotExists().on('local_threads').columns(['session_id', 'file_path']),

    db.schema
      .createTable('local_comments')
      .ifNotExists()
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('thread_id', 'text', (col) => col.notNull())
      .addColumn('author_kind', 'text', (col) => col.notNull())
      .addColumn('body', 'text', (col) => col.notNull())
      .addColumn('created_at', 'bigint', (col) => col.notNull())
      .addColumn('updated_at', 'bigint', (col) => col.notNull()),

    db.schema.createIndex('idx_local_comments_thread').ifNotExists().on('local_comments').columns(['thread_id', 'created_at']),

    db.schema
      .createTable('private_notes')
      .ifNotExists()
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('session_id', 'text', (col) => col.notNull())
      .addColumn('remote_thread_id', 'text')
      .addColumn('parent_note_id', 'text')
      .addColumn('file_path', 'text', (col) => col.notNull())
      .addColumn('side', 'text', (col) => col.notNull())
      .addColumn('line', 'integer', (col) => col.notNull())
      .addColumn('role', 'text', (col) => col.notNull())
      .addColumn('severity', 'text')
      .addColumn('short_title', 'text')
      .addColumn('body', 'text', (col) => col.notNull())
      .addColumn('suggested_reply', 'text')
      .addColumn('dismissed_at', 'bigint')
      .addColumn('created_at', 'bigint', (col) => col.notNull()),

    db.schema.createIndex('idx_private_notes_session').ifNotExists().on('private_notes').columns(['session_id', 'file_path']),

    db.schema
      .createTable('review_runs')
      .ifNotExists()
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('session_id', 'text', (col) => col.notNull())
      .addColumn('status', 'text', (col) => col.notNull())
      .addColumn('summary', 'text', (col) => col.notNull().defaultTo(''))
      .addColumn('error', 'text')
      .addColumn('created_at', 'bigint', (col) => col.notNull())
      .addColumn('finished_at', 'bigint'),

    db.schema.createIndex('idx_review_runs_session').ifNotExists().on('review_runs').columns(['session_id', 'created_at'])
  ];
}

/** Portable Kysely `db.schema` migrations for the code-review feature (SQLite + PostgreSQL). */
export const codeReviewMigrations = {
  '001_init': {
    async up(db: Kysely<unknown>) {
      for (const builder of codeReviewBuilders(db)) {
        await (builder as unknown as { execute(): Promise<unknown> }).execute();
      }
    }
  }
};

/** Compiled SQLite DDL steps derived directly from `codeReviewMigrations` (zero handwritten SQL). */
export const CODE_REVIEW_STEPS: readonly string[] = codeReviewBuilders(createSqliteCompilerDb()).map((builder) => builder.compile().sql);
