// What code review keeps: the reviews that were opened, the comments on local diffs, the private notes and the review runs.
import { read, write, type OperationTable } from '@mempengy/feature-api/main';
import type {
  CommentThread,
  DiffSide,
  FindingSeverity,
  PrivateNote,
  ReviewRun,
  ReviewSessionSummary,
  ReviewSource
} from '@mempengy/shared/features/code-review/common/types';
import { z } from 'zod';

/** Its `id` says what is reviewed, the same each time it is opened. The session is kept under an ID of its own. */
export type NewReviewSession = Omit<ReviewSessionSummary, 'viewedFiles' | 'updatedAt' | 'openCommentCount'>;

/** A review as it was left: what is kept of it beside the diff itself. */
export interface OpenedReview {
  session: ReviewSessionSummary;
  localThreads: CommentThread[];
  privateNotes: PrivateNote[];
  latestRun: ReviewRun | null;
}

export interface NewLocalThread {
  sessionId: string;
  filePath: string;
  side: DiffSide;
  lineStart: number;
  lineEnd?: number;
  authorKind?: 'user' | 'assistant';
  body: string;
}

/** Where a private note sits in a diff, and in which review and conversation. */
export interface NotePlace {
  sessionId: string;
  remoteThreadId?: string | null;
  parentNoteId?: string | null;
  filePath: string;
  side: DiffSide;
  line: number;
}

export interface NewPrivateNote extends NotePlace {
  role: 'user' | 'assistant';
  severity?: FindingSeverity | null;
  shortTitle?: string;
  body: string;
  suggestedReply?: string | null;
}

export interface CodeReviewData {
  sessions: {
    /** Records that a review was opened, and gives what is kept of it. */
    open(session: NewReviewSession): Promise<OpenedReview>;
    get(id: string): Promise<ReviewSessionSummary | null>;
    list(source?: ReviewSource): Promise<ReviewSessionSummary[]>;
    /** Gives the files marked as viewed afterwards. */
    setFileViewed(id: string, filePath: string, isViewed: boolean): Promise<string[]>;
  };
  threads: {
    list(sessionId: string): Promise<CommentThread[]>;
    create(thread: NewLocalThread): Promise<CommentThread>;
    reply(threadId: string, body: string, authorKind: 'user' | 'assistant'): Promise<CommentThread>;
    setResolved(threadId: string, isResolved: boolean): Promise<CommentThread>;
    /** The first comment of a thread takes the thread with it. */
    deleteComment(threadId: string, commentId: string): Promise<{ threadDeleted: boolean }>;
  };
  notes: {
    list(sessionId: string): Promise<PrivateNote[]>;
    add(note: NewPrivateNote): Promise<PrivateNote>;
    /** A question and the empty answer that will be filled in. */
    ask(place: NotePlace, question: string): Promise<{ question: PrivateNote; answer: PrivateNote }>;
    change(id: string, change: { body?: string; suggestedReply?: string | null }): Promise<PrivateNote | null>;
    dismiss(id: string): Promise<void>;
  };
  runs: {
    create(sessionId: string): Promise<ReviewRun>;
    finish(id: string, status: Exclude<ReviewRun['status'], 'running'>, summary: string, error?: string): Promise<ReviewRun>;
  };
  backup: {
    export(): Promise<unknown>;
  };
}

const id = z.string().max(10_000);
const text = z.string().max(10_000_000);
const side = z.enum(['old', 'new']);
const author = z.enum(['user', 'assistant']);
const source = z.enum(['git', 'github', 'gitlab']);
const line = z.number().int();
const severity = z.enum(['bug', 'idea']).nullable();

const session = z.strictObject({
  id,
  source,
  title: text,
  repoPath: z.string().max(10_000).nullable(),
  hostId: id.nullable(),
  repoSlug: id.nullable(),
  externalId: id.nullable(),
  baseRef: id,
  headRef: id
});
const placeFields = {
  sessionId: id,
  remoteThreadId: id.nullish(),
  parentNoteId: id.nullish(),
  filePath: id,
  side,
  line
};
const place = z.strictObject(placeFields);
const newNote = z.strictObject({
  ...placeFields,
  role: author,
  severity: severity.optional(),
  shortTitle: text.optional(),
  body: text,
  suggestedReply: text.nullish()
});
const newThread = z.strictObject({
  sessionId: id,
  filePath: id,
  side,
  lineStart: line,
  lineEnd: line.optional(),
  authorKind: author.optional(),
  body: text
});

const LARGE = 50_000_000;

export const codeReviewOperations: OperationTable<CodeReviewData> = {
  'sessions.open': write(z.tuple([session]), LARGE),
  'sessions.get': read(z.tuple([id])),
  'sessions.list': read(z.tuple([source.optional()])),
  'sessions.setFileViewed': write(z.tuple([id, id, z.boolean()])),
  'threads.list': read(z.tuple([id])),
  'threads.create': write(z.tuple([newThread]), LARGE),
  'threads.reply': write(z.tuple([id, text, author]), LARGE),
  'threads.setResolved': write(z.tuple([id, z.boolean()])),
  'threads.deleteComment': write(z.tuple([id, id])),
  'notes.list': read(z.tuple([id])),
  'notes.add': write(z.tuple([newNote]), LARGE),
  'notes.ask': write(z.tuple([place, text]), LARGE),
  'notes.change': write(z.tuple([id, z.strictObject({ body: text.optional(), suggestedReply: text.nullish() })]), LARGE),
  'notes.dismiss': write(z.tuple([id])),
  'runs.create': write(z.tuple([id])),
  'runs.finish': write(z.tuple([id, z.enum(['done', 'error', 'cancelled']), text, text.optional()]), LARGE),
  'backup.export': read(z.tuple([]))
};
