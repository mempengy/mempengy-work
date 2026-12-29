import type { SubmitResult } from '@mempengy/shared/ipc';
import { setWorkspaceStarting, showPreparation, workspaceStarting } from './tool-drafts';

/** The messages this window is having delivered, by chat, and whether the connection that tells how they get on was lost meanwhile. */
const submissions = new Map<string, { isCutOff: boolean }>();

const isPrepared = (threadId: string) => {
  const phase = workspaceStarting.value[threadId]?.phase;

  return !!phase && phase !== 'failed';
};

/**
 * Follows a message until the server has answered for it, so that the line about the session goes even when the word that ends it was
 * lost: away when the message was taken, and to a failure, with a button to try again, when the request failed.
 */
export async function followSubmission(threadId: string, submit: () => Promise<SubmitResult>): Promise<SubmitResult> {
  const submission = { isCutOff: false };
  submissions.set(threadId, submission);
  try {
    const outcome = await submit();
    // One that was not sent may have found another window's under way, whose line stays.
    if (outcome !== 'notSent' || submission.isCutOff) {
      setWorkspaceStarting(threadId, null);
    }

    return outcome;
  } catch (error) {
    if (isPrepared(threadId)) {
      showPreparation(threadId, 'failed', Date.now());
    }

    throw error;
  } finally {
    if (submissions.get(threadId) === submission) {
      submissions.delete(threadId);
    }
  }
}

/** The connection that tells of the chats `isAffected` names was lost. A message this window still has a request for is told by its answer. */
export function losePreparations(isAffected: (threadId: string) => boolean = () => true): void {
  for (const threadId of Object.keys(workspaceStarting.value).filter(isAffected)) {
    const submission = submissions.get(threadId);
    if (submission) {
      submission.isCutOff = true;
    } else if (isPrepared(threadId)) {
      showPreparation(threadId, 'failed', Date.now());
    }
  }
}
