import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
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

interface SessionRow {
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

interface LocalThreadRow {
  id: string;
  session_id: string;
  file_path: string;
  side: DiffSide;
  line_start: number;
  line_end: number;
  resolved_at: number | null;
  created_at: number;
}

interface LocalCommentRow {
  id: string;
  thread_id: string;
  author_kind: 'user' | 'assistant';
  body: string;
  created_at: number;
  updated_at: number;
}

interface PrivateNoteRow {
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

interface ReviewRunRow {
  id: string;
  session_id: string;
  status: ReviewRun['status'];
  summary: string;
  error: string | null;
  created_at: number;
  finished_at: number | null;
}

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
  constructor(private db: DatabaseSync) {}

  upsertSession(input: Omit<ReviewSessionSummary, 'viewedFiles' | 'updatedAt' | 'openCommentCount'>): ReviewSessionSummary {
    const now = Date.now();
    const existing = this.getSession(input.id);
    if (existing) {
      this.db
        .prepare(
          `UPDATE review_sessions
           SET title = ?, repo_path = ?, host_id = ?, repo_slug = ?, external_id = ?, base_ref = ?, head_ref = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(input.title, input.repoPath, input.hostId, input.repoSlug, input.externalId, input.baseRef, input.headRef, now, input.id);

      return this.getSession(input.id)!;
    }

    this.db
      .prepare(
        `INSERT INTO review_sessions (id, source, title, repo_path, host_id, repo_slug, external_id, base_ref, head_ref, viewed_files, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`
      )
      .run(input.id, input.source, input.title, input.repoPath, input.hostId, input.repoSlug, input.externalId, input.baseRef, input.headRef, now);

    return this.getSession(input.id)!;
  }

  getSession(id: string): ReviewSessionSummary | null {
    const row = this.db.prepare('SELECT * FROM review_sessions WHERE id = ?').get(id) as SessionRow | undefined;

    return row ? toSessionSummary(row) : null;
  }

  listSessions(source?: ReviewSource, limit = 20): ReviewSessionSummary[] {
    const rows = (source
      ? this.db.prepare('SELECT * FROM review_sessions WHERE source = ? ORDER BY updated_at DESC LIMIT ?').all(source, limit)
      : this.db.prepare('SELECT * FROM review_sessions ORDER BY updated_at DESC LIMIT ?').all(limit)) as unknown as SessionRow[];

    return rows.map((row) => {
      const open = this.db.prepare('SELECT COUNT(*) AS count FROM local_threads WHERE session_id = ? AND resolved_at IS NULL').get(row.id) as { count: number };

      return toSessionSummary(row, open.count);
    });
  }

  setFileViewed(sessionId: string, filePath: string, isViewed: boolean): string[] {
    const session = this.getSession(sessionId);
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
    this.db.prepare('UPDATE review_sessions SET viewed_files = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(updated), Date.now(), sessionId);

    return updated;
  }

  // ---- Local Git Comment Threads ----

  listLocalThreads(sessionId: string): CommentThread[] {
    const threads = this.db.prepare('SELECT * FROM local_threads WHERE session_id = ? ORDER BY created_at ASC').all(sessionId) as unknown as LocalThreadRow[];

    return threads.map((thread) => this.hydrateLocalThread(thread));
  }

  getLocalThread(threadId: string): CommentThread | null {
    const thread = this.db.prepare('SELECT * FROM local_threads WHERE id = ?').get(threadId) as LocalThreadRow | undefined;

    return thread ? this.hydrateLocalThread(thread) : null;
  }

  createLocalThread(input: {
    sessionId: string;
    filePath: string;
    side: DiffSide;
    lineStart: number;
    lineEnd?: number;
    authorKind?: 'user' | 'assistant';
    body: string;
  }): CommentThread {
    const now = Date.now();
    const threadId = `lt-${randomUUID()}`;
    const commentId = `lc-${randomUUID()}`;
    const lineEnd = input.lineEnd ?? input.lineStart;
    this.db
      .prepare(
        `INSERT INTO local_threads (id, session_id, file_path, side, line_start, line_end, resolved_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .run(threadId, input.sessionId, input.filePath, input.side, input.lineStart, lineEnd, now);
    this.db
      .prepare(
        `INSERT INTO local_comments (id, thread_id, author_kind, body, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(commentId, threadId, input.authorKind ?? 'user', input.body, now, now);
    this.touchSession(input.sessionId);

    return this.getLocalThread(threadId)!;
  }

  replyLocalThread(threadId: string, body: string, authorKind: 'user' | 'assistant' = 'user'): CommentThread {
    const thread = this.db.prepare('SELECT * FROM local_threads WHERE id = ?').get(threadId) as LocalThreadRow | undefined;
    if (!thread) {
      throw new Error('Comment thread not found.');
    }

    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO local_comments (id, thread_id, author_kind, body, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(`lc-${randomUUID()}`, threadId, authorKind, body, now, now);
    this.touchSession(thread.session_id);

    return this.getLocalThread(threadId)!;
  }

  setLocalThreadResolved(threadId: string, isResolved: boolean): CommentThread {
    const thread = this.db.prepare('SELECT * FROM local_threads WHERE id = ?').get(threadId) as LocalThreadRow | undefined;
    if (!thread) {
      throw new Error('Comment thread not found.');
    }

    this.db.prepare('UPDATE local_threads SET resolved_at = ? WHERE id = ?').run(isResolved ? Date.now() : null, threadId);
    this.touchSession(thread.session_id);

    return this.getLocalThread(threadId)!;
  }

  deleteLocalComment(threadId: string, commentId: string): { threadDeleted: boolean } {
    const thread = this.db.prepare('SELECT * FROM local_threads WHERE id = ?').get(threadId) as LocalThreadRow | undefined;
    if (!thread) {
      return { threadDeleted: false };
    }

    const first = this.db.prepare('SELECT id FROM local_comments WHERE thread_id = ? ORDER BY created_at ASC LIMIT 1').get(threadId) as
      { id: string } | undefined;

    if (first && first.id === commentId) {
      this.db.prepare('DELETE FROM local_comments WHERE thread_id = ?').run(threadId);
      this.db.prepare('DELETE FROM local_threads WHERE id = ?').run(threadId);
      this.touchSession(thread.session_id);

      return { threadDeleted: true };
    }

    this.db.prepare('DELETE FROM local_comments WHERE id = ? AND thread_id = ?').run(commentId, threadId);
    const remaining = this.db.prepare('SELECT COUNT(*) AS count FROM local_comments WHERE thread_id = ?').get(threadId) as { count: number };
    if (remaining.count === 0) {
      this.db.prepare('DELETE FROM local_threads WHERE id = ?').run(threadId);
      this.touchSession(thread.session_id);

      return { threadDeleted: true };
    }

    this.touchSession(thread.session_id);

    return { threadDeleted: false };
  }

  // ---- Strictly Local Private AI Notes (never read by GitHub/GitLab providers) ----

  listPrivateNotes(sessionId: string): PrivateNote[] {
    const rows = this.db
      .prepare('SELECT * FROM private_notes WHERE session_id = ? AND dismissed_at IS NULL ORDER BY created_at ASC')
      .all(sessionId) as unknown as PrivateNoteRow[];

    return rows.map(toPrivateNote);
  }

  addPrivateNote(input: {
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
  }): PrivateNote {
    const id = input.id ?? `pn-${randomUUID()}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO private_notes (id, session_id, remote_thread_id, parent_note_id, file_path, side, line, role, severity, short_title, body, suggested_reply, dismissed_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .run(
        id,
        input.sessionId,
        input.remoteThreadId ?? null,
        input.parentNoteId ?? null,
        input.filePath,
        input.side,
        input.line,
        input.role,
        input.severity ?? null,
        input.shortTitle ?? null,
        input.body,
        input.suggestedReply ?? null,
        now
      );

    return toPrivateNote(this.db.prepare('SELECT * FROM private_notes WHERE id = ?').get(id) as unknown as PrivateNoteRow);
  }

  updatePrivateNote(id: string, patch: { body?: string; suggestedReply?: string | null }): PrivateNote | null {
    const existing = this.db.prepare('SELECT * FROM private_notes WHERE id = ?').get(id) as PrivateNoteRow | undefined;
    if (!existing) {
      return null;
    }

    this.db
      .prepare('UPDATE private_notes SET body = ?, suggested_reply = ? WHERE id = ?')
      .run(patch.body ?? existing.body, patch.suggestedReply !== undefined ? patch.suggestedReply : existing.suggested_reply, id);

    return toPrivateNote(this.db.prepare('SELECT * FROM private_notes WHERE id = ?').get(id) as unknown as PrivateNoteRow);
  }

  dismissPrivateNote(id: string): void {
    this.db.prepare('UPDATE private_notes SET dismissed_at = ? WHERE id = ?').run(Date.now(), id);
  }

  // ---- Review Runs ----

  createReviewRun(sessionId: string): ReviewRun {
    const id = `rr-${randomUUID()}`;
    const now = Date.now();
    this.db
      .prepare(`INSERT INTO review_runs (id, session_id, status, summary, error, created_at, finished_at) VALUES (?, ?, 'running', '', NULL, ?, NULL)`)
      .run(id, sessionId, now);

    return toReviewRun(this.db.prepare('SELECT * FROM review_runs WHERE id = ?').get(id) as unknown as ReviewRunRow);
  }

  finishReviewRun(id: string, status: Exclude<ReviewRun['status'], 'running'>, summary: string, error?: string): ReviewRun {
    const now = Date.now();
    this.db.prepare('UPDATE review_runs SET status = ?, summary = ?, error = ?, finished_at = ? WHERE id = ?').run(status, summary, error ?? null, now, id);

    return toReviewRun(this.db.prepare('SELECT * FROM review_runs WHERE id = ?').get(id) as unknown as ReviewRunRow);
  }

  latestReviewRun(sessionId: string): ReviewRun | null {
    const row = this.db.prepare('SELECT * FROM review_runs WHERE session_id = ? ORDER BY created_at DESC LIMIT 1').get(sessionId) as ReviewRunRow | undefined;

    return row ? toReviewRun(row) : null;
  }

  // ---- Export / Import (never contains secrets/tokens) ----

  exportData(): unknown {
    return {
      sessions: this.db.prepare('SELECT * FROM review_sessions').all(),
      localThreads: this.db.prepare('SELECT * FROM local_threads').all(),
      localComments: this.db.prepare('SELECT * FROM local_comments').all(),
      privateNotes: this.db.prepare('SELECT * FROM private_notes WHERE dismissed_at IS NULL').all(),
      reviewRuns: this.db.prepare('SELECT * FROM review_runs').all()
    };
  }

  private hydrateLocalThread(row: LocalThreadRow): CommentThread {
    const comments = this.db.prepare('SELECT * FROM local_comments WHERE thread_id = ? ORDER BY created_at ASC').all(row.id) as unknown as LocalCommentRow[];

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

  private touchSession(sessionId: string): void {
    this.db.prepare('UPDATE review_sessions SET updated_at = ? WHERE id = ?').run(Date.now(), sessionId);
  }
}
