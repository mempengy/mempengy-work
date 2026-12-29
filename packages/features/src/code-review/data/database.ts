// Code review's data as it is in the feature's own database.
import { createHash, randomUUID } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { FeatureDb } from '@mempengy/feature-api/data';
import type { NewLocalThread, NewPrivateNote, NewReviewSession } from './operations';
import type {
  CommentThread,
  DiffSide,
  FindingSeverity,
  PrivateNote,
  ReviewRun,
  ReviewSessionSummary,
  ReviewSource,
  ThreadComment
} from '@mempengy/shared/features/code-review/common/types';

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

export class CodeReviewRows {
  private readonly db: Kysely<CodeReviewDatabase>;

  constructor(
    private readonly featureDb: FeatureDb<CodeReviewDatabase>,
    private readonly ownerId: string
  ) {
    this.db = featureDb.kysely;
  }

  /** The ID a review is kept under. What it is a review of is no ID by itself: other people of the server may review the same. */
  private ownIdOf(reviewed: string): string {
    return createHash('sha256')
      .update(JSON.stringify([this.ownerId, reviewed]))
      .digest('hex');
  }

  async upsertSession(input: NewReviewSession): Promise<ReviewSessionSummary> {
    const now = Date.now();
    const id = this.ownIdOf(input.id);
    // Reviews were first kept under what they are of.
    const existing = (await this.getSession(id)) ?? (await this.getSession(input.id));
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
        .where('id', '=', existing.id)
        .execute();

      return (await this.getSession(existing.id))!;
    }

    await this.db
      .insertInto('review_sessions')
      .values({
        id,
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

    return (await this.getSession(id))!;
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

  async createLocalThread(input: NewLocalThread): Promise<CommentThread> {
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

  async addPrivateNote(input: NewPrivateNote & { id?: string }): Promise<PrivateNote> {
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

  // ---- Export ----

  async exportData(): Promise<unknown> {
    return {
      sessions: await this.featureDb.all(this.db.selectFrom('review_sessions').selectAll()),
      localThreads: await this.featureDb.all(this.db.selectFrom('local_threads').selectAll()),
      localComments: await this.featureDb.all(this.db.selectFrom('local_comments').selectAll()),
      privateNotes: await this.featureDb.all(this.db.selectFrom('private_notes').selectAll().where('dismissed_at', 'is', null)),
      reviewRuns: await this.featureDb.all(this.db.selectFrom('review_runs').selectAll())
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
