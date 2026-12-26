import { randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { FeatureDb } from '../../../src/feature-api/main';
import type { CommentThread, DiffSide, FindingSeverity, PrivateNote, ReviewRun, ReviewSessionSummary, ReviewSource, ThreadComment } from '../common/types';

export const STORE_STEPS: readonly string[] = [
  `CREATE TABLE review_sessions (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    title TEXT NOT NULL,
    repo_path TEXT,
    host_id TEXT,
    repo_slug TEXT,
    external_id TEXT,
    base_ref TEXT NOT NULL,
    head_ref TEXT NOT NULL,
    viewed_files TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX idx_review_sessions_updated ON review_sessions (updated_at DESC)`,
  `CREATE TABLE local_threads (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    file_path TEXT NOT NULL,
    side TEXT NOT NULL,
    line_start INTEGER NOT NULL,
    line_end INTEGER NOT NULL,
    resolved_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX idx_local_threads_session ON local_threads (session_id, file_path)`,
  `CREATE TABLE local_comments (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    author_kind TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX idx_local_comments_thread ON local_comments (thread_id, created_at ASC)`,
  `CREATE TABLE private_notes (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    remote_thread_id TEXT,
    file_path TEXT NOT NULL,
    side TEXT NOT NULL,
    line INTEGER NOT NULL,
    role TEXT NOT NULL,
    severity TEXT,
    short_title TEXT,
    body TEXT NOT NULL,
    suggested_reply TEXT,
    dismissed_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX idx_private_notes_session ON private_notes (session_id, file_path)`,
  `CREATE TABLE review_runs (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    status TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    error TEXT,
    created_at INTEGER NOT NULL,
    finished_at INTEGER
  )`,
  `CREATE INDEX idx_review_runs_session ON review_runs (session_id, created_at DESC)`,
  `ALTER TABLE private_notes ADD COLUMN parent_note_id TEXT`
];

interface ReviewSessionsTable {
  id: string;
  source: ReviewSource;
  title: string;
  repo_path: string | null;
  host_id: string | null;
  repo_slug: string | null;
  external_id: string | null;
  base_ref: string;
  head_ref: string;
  viewed_files: string;
  updated_at: number;
}

interface LocalThreadsTable {
  id: string;
  session_id: string;
  file_path: string;
  side: DiffSide;
  line_start: number;
  line_end: number;
  resolved_at: number | null;
  created_at: number;
}

interface LocalCommentsTable {
  id: string;
  thread_id: string;
  author_kind: 'user' | 'assistant';
  body: string;
  created_at: number;
  updated_at: number;
}

interface PrivateNotesTable {
  id: string;
  session_id: string;
  remote_thread_id: string | null;
  parent_note_id: string | null;
  file_path: string;
  side: DiffSide;
  line: number;
  role: 'user' | 'assistant';
  severity: FindingSeverity | null;
  short_title: string | null;
  body: string;
  suggested_reply: string | null;
  dismissed_at: number | null;
  created_at: number;
}

interface ReviewRunsTable {
  id: string;
  session_id: string;
  status: ReviewRun['status'];
  summary: string;
  error: string | null;
  created_at: number;
  finished_at: number | null;
}

export interface CodeReviewDatabase {
  review_sessions: ReviewSessionsTable;
  local_threads: LocalThreadsTable;
  local_comments: LocalCommentsTable;
  private_notes: PrivateNotesTable;
  review_runs: ReviewRunsTable;
}

type SessionRow = Selectable<ReviewSessionsTable>;
type LocalThreadRow = Selectable<LocalThreadsTable>;
type PrivateNoteRow = Selectable<PrivateNotesTable>;
type ReviewRunRow = Selectable<ReviewRunsTable>;

function parseViewedFiles(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;

    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function toSessionSummary(row: SessionRow, openCommentCount?: number): ReviewSessionSummary {
  return {
    id: row.id,
    source: row.source,
    title: row.title,
    repoPath: row.repo_path,
    hostId: row.host_id,
    repoSlug: row.repo_slug,
    externalId: row.external_id,
    baseRef: row.base_ref,
    headRef: row.head_ref,
    viewedFiles: parseViewedFiles(row.viewed_files),
    updatedAt: row.updated_at,
    openCommentCount
  };
}

function toPrivateNote(row: PrivateNoteRow): PrivateNote {
  return {
    id: row.id,
    sessionId: row.session_id,
    remoteThreadId: row.remote_thread_id,
    parentNoteId: row.parent_note_id,
    filePath: row.file_path,
    side: row.side,
    line: row.line,
    role: row.role,
    severity: row.severity,
    shortTitle: row.short_title ?? undefined,
    body: row.body,
    suggestedReply: row.suggested_reply,
    createdAt: row.created_at
  };
}

function toReviewRun(row: ReviewRunRow): ReviewRun {
  return {
    id: row.id,
    sessionId: row.session_id,
    status: row.status,
    summary: row.summary,
    error: row.error ?? undefined,
    createdAt: row.created_at,
    finishedAt: row.finished_at ?? undefined
  };
}

export class CodeReviewStore {
  private readonly db: Kysely<CodeReviewDatabase>;

  constructor(private readonly featureDb: FeatureDb<CodeReviewDatabase>) {
    this.db = featureDb.kysely;
  }

  async upsertSession(input: Omit<ReviewSessionSummary, 'viewedFiles' | 'updatedAt' | 'openCommentCount'>): Promise<ReviewSessionSummary> {
    const now = Date.now();
    const existing = await this.getSession(input.id);
    if (existing) {
      await this.db
        .updateTable('review_sessions')
        .set({
          title: input.title,
          repo_path: input.repoPath,
          host_id: input.hostId,
          repo_slug: input.repoSlug,
          external_id: input.externalId,
          base_ref: input.baseRef,
          head_ref: input.headRef,
          updated_at: now
        })
        .where('id', '=', input.id)
        .execute();

      return (await this.getSession(input.id))!;
    }

    await this.db
      .insertInto('review_sessions')
      .values({
        id: input.id,
        source: input.source,
        title: input.title,
        repo_path: input.repoPath,
        host_id: input.hostId,
        repo_slug: input.repoSlug,
        external_id: input.externalId,
        base_ref: input.baseRef,
        head_ref: input.headRef,
        viewed_files: '[]',
        updated_at: now
      })
      .execute();

    return (await this.getSession(input.id))!;
  }

  async getSession(id: string): Promise<ReviewSessionSummary | null> {
    const row = await this.db.selectFrom('review_sessions').selectAll().where('id', '=', id).executeTakeFirst();

    return row ? toSessionSummary(row) : null;
  }

  async listSessions(source?: ReviewSource, limit = 20): Promise<ReviewSessionSummary[]> {
    let query = this.db.selectFrom('review_sessions').selectAll();
    if (source) {
      query = query.where('source', '=', source);
    }

    const rows = await query.orderBy('updated_at', 'desc').limit(limit).execute();
    const summaries: ReviewSessionSummary[] = [];
    for (const row of rows) {
      const open = await this.db
        .selectFrom('local_threads')
        .select((eb) => eb.fn.countAll<number>().as('count'))
        .where('session_id', '=', row.id)
        .where('resolved_at', 'is', null)
        .executeTakeFirst();
      summaries.push(toSessionSummary(row, Number(open?.count ?? 0)));
    }

    return summaries;
  }

  async setFileViewed(sessionId: string, filePath: string, isViewed: boolean): Promise<string[]> {
    const session = await this.getSession(sessionId);
    if (!session) {
      return [];
    }

    const next = new Set(session.viewedFiles);
    if (isViewed) {
      next.add(filePath);
    } else {
      next.delete(filePath);
    }

    const updated = [...next];
    await this.db
      .updateTable('review_sessions')
      .set({ viewed_files: JSON.stringify(updated), updated_at: Date.now() })
      .where('id', '=', sessionId)
      .execute();

    return updated;
  }

  // ---- Local Git Comment Threads ----

  async listLocalThreads(sessionId: string): Promise<CommentThread[]> {
    const threads = await this.db.selectFrom('local_threads').selectAll().where('session_id', '=', sessionId).orderBy('created_at', 'asc').execute();

    return Promise.all(threads.map((thread) => this.hydrateLocalThread(thread)));
  }

  async getLocalThread(threadId: string): Promise<CommentThread | null> {
    const thread = await this.db.selectFrom('local_threads').selectAll().where('id', '=', threadId).executeTakeFirst();

    return thread ? this.hydrateLocalThread(thread) : null;
  }

  async createLocalThread(input: {
    sessionId: string;
    filePath: string;
    side: DiffSide;
    lineStart: number;
    lineEnd?: number;
    authorKind?: 'user' | 'assistant';
    body: string;
  }): Promise<CommentThread> {
    const now = Date.now();
    const threadId = `lt-${randomUUID()}`;
    const commentId = `lc-${randomUUID()}`;
    const lineEnd = input.lineEnd ?? input.lineStart;
    await this.db
      .insertInto('local_threads')
      .values({
        id: threadId,
        session_id: input.sessionId,
        file_path: input.filePath,
        side: input.side,
        line_start: input.lineStart,
        line_end: lineEnd,
        resolved_at: null,
        created_at: now
      })
      .execute();
    await this.db
      .insertInto('local_comments')
      .values({
        id: commentId,
        thread_id: threadId,
        author_kind: input.authorKind ?? 'user',
        body: input.body,
        created_at: now,
        updated_at: now
      })
      .execute();
    await this.touchSession(input.sessionId);

    return (await this.getLocalThread(threadId))!;
  }

  async replyLocalThread(threadId: string, body: string, authorKind: 'user' | 'assistant' = 'user'): Promise<CommentThread> {
    const thread = await this.db.selectFrom('local_threads').selectAll().where('id', '=', threadId).executeTakeFirst();
    if (!thread) {
      throw new Error('Comment thread not found.');
    }

    const now = Date.now();
    await this.db
      .insertInto('local_comments')
      .values({
        id: `lc-${randomUUID()}`,
        thread_id: threadId,
        author_kind: authorKind,
        body,
        created_at: now,
        updated_at: now
      })
      .execute();
    await this.touchSession(thread.session_id);

    return (await this.getLocalThread(threadId))!;
  }

  async setLocalThreadResolved(threadId: string, isResolved: boolean): Promise<CommentThread> {
    const thread = await this.db.selectFrom('local_threads').selectAll().where('id', '=', threadId).executeTakeFirst();
    if (!thread) {
      throw new Error('Comment thread not found.');
    }

    await this.db
      .updateTable('local_threads')
      .set({ resolved_at: isResolved ? Date.now() : null })
      .where('id', '=', threadId)
      .execute();
    await this.touchSession(thread.session_id);

    return (await this.getLocalThread(threadId))!;
  }

  async deleteLocalComment(threadId: string, commentId: string): Promise<{ threadDeleted: boolean }> {
    const thread = await this.db.selectFrom('local_threads').selectAll().where('id', '=', threadId).executeTakeFirst();
    if (!thread) {
      return { threadDeleted: false };
    }

    const first = await this.db
      .selectFrom('local_comments')
      .select('id')
      .where('thread_id', '=', threadId)
      .orderBy('created_at', 'asc')
      .limit(1)
      .executeTakeFirst();

    if (first && first.id === commentId) {
      await this.db.deleteFrom('local_comments').where('thread_id', '=', threadId).execute();
      await this.db.deleteFrom('local_threads').where('id', '=', threadId).execute();
      await this.touchSession(thread.session_id);

      return { threadDeleted: true };
    }

    await this.db.deleteFrom('local_comments').where('id', '=', commentId).where('thread_id', '=', threadId).execute();
    const remaining = await this.db
      .selectFrom('local_comments')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('thread_id', '=', threadId)
      .executeTakeFirst();
    if (Number(remaining?.count ?? 0) === 0) {
      await this.db.deleteFrom('local_threads').where('id', '=', threadId).execute();
      await this.touchSession(thread.session_id);

      return { threadDeleted: true };
    }

    await this.touchSession(thread.session_id);

    return { threadDeleted: false };
  }

  // ---- Strictly Local Private AI Notes (never read by GitHub/GitLab providers) ----

  async listPrivateNotes(sessionId: string): Promise<PrivateNote[]> {
    const rows = await this.db
      .selectFrom('private_notes')
      .selectAll()
      .where('session_id', '=', sessionId)
      .where('dismissed_at', 'is', null)
      .orderBy('created_at', 'asc')
      .execute();

    return rows.map(toPrivateNote);
  }

  async addPrivateNote(input: {
    id?: string;
    sessionId: string;
    remoteThreadId?: string | null;
    parentNoteId?: string | null;
    filePath: string;
    side: DiffSide;
    line: number;
    role: 'user' | 'assistant';
    severity?: FindingSeverity | null;
    shortTitle?: string;
    body: string;
    suggestedReply?: string | null;
  }): Promise<PrivateNote> {
    const id = input.id ?? `pn-${randomUUID()}`;
    const now = Date.now();
    await this.db
      .insertInto('private_notes')
      .values({
        id,
        session_id: input.sessionId,
        remote_thread_id: input.remoteThreadId ?? null,
        parent_note_id: input.parentNoteId ?? null,
        file_path: input.filePath,
        side: input.side,
        line: input.line,
        role: input.role,
        severity: input.severity ?? null,
        short_title: input.shortTitle ?? null,
        body: input.body,
        suggested_reply: input.suggestedReply ?? null,
        dismissed_at: null,
        created_at: now
      })
      .execute();

    const row = await this.db.selectFrom('private_notes').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

    return toPrivateNote(row);
  }

  async updatePrivateNote(id: string, patch: { body?: string; suggestedReply?: string | null }): Promise<PrivateNote | null> {
    const existing = await this.db.selectFrom('private_notes').selectAll().where('id', '=', id).executeTakeFirst();
    if (!existing) {
      return null;
    }

    await this.db
      .updateTable('private_notes')
      .set({
        body: patch.body ?? existing.body,
        suggested_reply: patch.suggestedReply !== undefined ? patch.suggestedReply : existing.suggested_reply
      })
      .where('id', '=', id)
      .execute();

    const row = await this.db.selectFrom('private_notes').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

    return toPrivateNote(row);
  }

  async dismissPrivateNote(id: string): Promise<void> {
    await this.db.updateTable('private_notes').set({ dismissed_at: Date.now() }).where('id', '=', id).execute();
  }

  // ---- Review Runs ----

  async createReviewRun(sessionId: string): Promise<ReviewRun> {
    const id = `rr-${randomUUID()}`;
    const now = Date.now();
    await this.db
      .insertInto('review_runs')
      .values({
        id,
        session_id: sessionId,
        status: 'running',
        summary: '',
        error: null,
        created_at: now,
        finished_at: null
      })
      .execute();

    const row = await this.db.selectFrom('review_runs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

    return toReviewRun(row);
  }

  async finishReviewRun(id: string, status: Exclude<ReviewRun['status'], 'running'>, summary: string, error?: string): Promise<ReviewRun> {
    const now = Date.now();
    await this.db
      .updateTable('review_runs')
      .set({ status, summary, error: error ?? null, finished_at: now })
      .where('id', '=', id)
      .execute();

    const row = await this.db.selectFrom('review_runs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

    return toReviewRun(row);
  }

  async latestReviewRun(sessionId: string): Promise<ReviewRun | null> {
    const row = await this.db
      .selectFrom('review_runs')
      .selectAll()
      .where('session_id', '=', sessionId)
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();

    return row ? toReviewRun(row) : null;
  }

  // ---- Export / Import (kept sync until Wave 5 switches DataTransfer to async) ----

  exportData(): unknown {
    return {
      sessions: this.featureDb.all(this.db.selectFrom('review_sessions').selectAll()),
      localThreads: this.featureDb.all(this.db.selectFrom('local_threads').selectAll()),
      localComments: this.featureDb.all(this.db.selectFrom('local_comments').selectAll()),
      privateNotes: this.featureDb.all(this.db.selectFrom('private_notes').selectAll().where('dismissed_at', 'is', null)),
      reviewRuns: this.featureDb.all(this.db.selectFrom('review_runs').selectAll())
    };
  }

  private async hydrateLocalThread(row: LocalThreadRow): Promise<CommentThread> {
    const comments = await this.db.selectFrom('local_comments').selectAll().where('thread_id', '=', row.id).orderBy('created_at', 'asc').execute();

    return {
      id: row.id,
      filePath: row.file_path,
      side: row.side,
      lineStart: row.line_start,
      lineEnd: row.line_end,
      isResolved: row.resolved_at !== null,
      isRemote: false,
      comments: comments.map<ThreadComment>((comment) => ({
        id: comment.id,
        author: comment.author_kind === 'assistant' ? 'AI' : 'You',
        body: comment.body,
        createdAt: comment.created_at,
        isOwn: comment.author_kind === 'user',
        isAssistant: comment.author_kind === 'assistant'
      }))
    };
  }

  private async touchSession(sessionId: string): Promise<void> {
    await this.db.updateTable('review_sessions').set({ updated_at: Date.now() }).where('id', '=', sessionId).execute();
  }
}
