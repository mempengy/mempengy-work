import type { Attachment } from '../shared/attachments';
import type { SubmitResult } from '../shared/ipc';
import { MAX_QUEUED } from '../shared/queue';
import type { RunHooks } from './run-hooks';
import type { RunCoordinator } from './runs';
import type { SessionStore } from './sessions';

export interface MessageSubmissionDeps {
  runs: Pick<RunCoordinator, 'start' | 'isBusy'>;
  sessions: Pick<SessionStore, 'enqueue' | 'snapshot'>;
  hooks: RunHooks;
}

/**
 * Where the user's messages and comments come in. Who a message is for, and whether it is sent or waits, is decided here from what
 * is true now: a window only has a copy of it, which may be out of date.
 */
export class MessageSubmission {
  constructor(private deps: MessageSubmissionDeps) {}

  /** Takes a message for a chat. Throws when a feature cannot do what the message asks; nothing is sent then. */
  submit(threadId: string, rawText: string, attachments: Attachment[] = []): SubmitResult {
    const { runs, sessions, hooks } = this.deps;
    const text = rawText.trim();
    if (!text && !attachments.length) {
      return 'notSent';
    }

    const message = { text, hasAttachments: attachments.length > 0 };
    if (hooks.takeMessage?.(threadId, message)) {
      return 'experts';
    }

    // Before the message acts on anything: one that cannot be taken must change nothing.
    if (runs.isBusy(threadId) && (sessions.snapshot(threadId).state.queue?.items.length ?? 0) >= MAX_QUEUED) {
      return 'queueFull';
    }

    hooks.beforeMessage?.(threadId, message);
    if (runs.isBusy(threadId)) {
      return sessions.enqueue(threadId, text, attachments) ? 'queued' : 'queueFull';
    }

    return runs.start(threadId, text, attachments) ? 'sent' : 'notSent';
  }

  /** The user wrote a comment, or a reply in the thread of `commentId`. */
  commentAdded(threadId: string, commentId: number, text: string) {
    this.deps.hooks.onComment?.(threadId, commentId, text);
  }
}
