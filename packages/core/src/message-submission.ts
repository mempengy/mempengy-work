import type { Attachment } from '@mempengy/shared/attachments';
import type { SubmitResult } from '@mempengy/shared/ipc';
import { MAX_QUEUED } from '@mempengy/shared/queue';
import type { ChatAccess } from './chat-access';
import type { RunHooks } from './run-hooks';
import type { RunCoordinator } from './runs';
import type { SessionStore } from './sessions';

export interface MessageSubmissionDeps {
  runs: Pick<RunCoordinator, 'start' | 'isBusy'>;
  sessions: Pick<SessionStore, 'enqueue' | 'snapshot'>;
  hooks: RunHooks;
  /** Takes what a message waiting in the queue was sent with, so the chat still has it when the message is sent. */
  access?: ChatAccess;
}

/**
 * Where the user's messages come in. Who a message is for, and whether it is sent or waits, is decided here from what
 * is true now: a window only has a copy of it, which may be out of date.
 */
export class MessageSubmission {
  constructor(private deps: MessageSubmissionDeps) {}

  /** Takes a message for a chat. Throws when a feature cannot do what the message asks; nothing is sent then. */
  submit(threadId: string, rawText: string, attachments: Attachment[] = []): SubmitResult {
    const { hooks } = this.deps;
    const text = rawText.trim();
    if (!text && !attachments.length) {
      return 'notSent';
    }

    const message = { text, hasAttachments: attachments.length > 0 };
    if (hooks.takeMessage?.(threadId, message)) {
      return 'taken';
    }

    // Before the message acts on anything: one that cannot be taken must change nothing.
    if (this.isQueueFull(threadId)) {
      return 'queueFull';
    }

    hooks.beforeMessage?.(threadId, message);

    return this.send(threadId, text, attachments);
  }

  private isQueueFull(threadId: string): boolean {
    const { runs, sessions } = this.deps;

    return runs.isBusy(threadId) && (sessions.snapshot(threadId).state.queue?.items.length ?? 0) >= MAX_QUEUED;
  }

  private send(threadId: string, text: string, attachments: Attachment[]): SubmitResult {
    const { runs, sessions } = this.deps;
    if (runs.isBusy(threadId)) {
      this.deps.access?.adopt(threadId);

      return sessions.enqueue(threadId, text, attachments) ? 'queued' : 'queueFull';
    }

    return runs.start(threadId, text, attachments) ? 'sent' : 'notSent';
  }

  /** Whether a message from the app itself can be taken. */
  canDeliver(threadId: string): boolean {
    return !this.isQueueFull(threadId);
  }

  /** A message the app writes for the user: it waits its turn like any other, and no feature reads it for mentions. */
  deliver(threadId: string, text: string): SubmitResult {
    return this.send(threadId, text, []);
  }
}
