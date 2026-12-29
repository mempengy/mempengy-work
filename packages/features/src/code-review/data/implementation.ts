// The operations of code review, on its rows.
import type { FeatureDataSide } from '@mempengy/feature-api/main';
import { CodeReviewRows, type CodeReviewDatabase } from './database';
import type { CodeReviewData } from './operations';

/**
 * Each operation that reads before it writes, or writes more than once, runs in one transaction, so two callers cannot undo each
 * other and nothing is left half done.
 */
export function createCodeReviewData({ db, ownerId }: FeatureDataSide<CodeReviewDatabase>): CodeReviewData {
  const rows = new CodeReviewRows(db, ownerId);
  const atomically = <Result>(work: (within: CodeReviewRows) => Promise<Result>): Promise<Result> =>
    db.transaction((tx) => work(new CodeReviewRows({ ...db, kysely: tx }, ownerId)));

  return {
    sessions: {
      open: (input) =>
        atomically(async (within) => {
          const session = await within.upsertSession(input);

          return {
            session,
            localThreads: input.source === 'git' ? await within.listLocalThreads(session.id) : [],
            privateNotes: await within.listPrivateNotes(session.id),
            latestRun: await within.latestReviewRun(session.id)
          };
        }),
      get: (id) => rows.getSession(id),
      list: (source) => rows.listSessions(source),
      setFileViewed: (id, filePath, isViewed) => atomically((within) => within.setFileViewed(id, filePath, isViewed))
    },
    threads: {
      list: (sessionId) => rows.listLocalThreads(sessionId),
      create: (thread) => atomically((within) => within.createLocalThread(thread)),
      reply: (threadId, body, authorKind) => atomically((within) => within.replyLocalThread(threadId, body, authorKind)),
      setResolved: (threadId, isResolved) => atomically((within) => within.setLocalThreadResolved(threadId, isResolved)),
      deleteComment: (threadId, commentId) => atomically((within) => within.deleteLocalComment(threadId, commentId))
    },
    notes: {
      list: (sessionId) => rows.listPrivateNotes(sessionId),
      add: (note) => rows.addPrivateNote(note),
      ask: (place, question) =>
        atomically(async (within) => ({
          question: await within.addPrivateNote({ ...place, role: 'user', body: question }),
          answer: await within.addPrivateNote({ ...place, role: 'assistant', body: '' })
        })),
      change: (id, change) => atomically((within) => within.updatePrivateNote(id, change)),
      dismiss: (id) => rows.dismissPrivateNote(id)
    },
    runs: {
      create: (sessionId) => rows.createReviewRun(sessionId),
      finish: (id, status, summary, error) => rows.finishReviewRun(id, status, summary, error)
    },
    backup: { export: () => rows.exportData() }
  };
}
