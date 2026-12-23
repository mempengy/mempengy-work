import { chatSlots } from '@/chat-slots';
import { queueOf, stateOf } from '@/agent';
import type { Comment } from '../../../../shared/ipc';
import { isAskFor } from '../../../../shared/comment-asks';
import { unanswered } from '../../../../shared/comment-rules';
import { copy } from '../../../../themes/active';
import { actorName, personaName } from '../../state';

export interface AskStatus {
  isQueued: boolean;
  text: string;
}

/** Whether the chat's agent has this request in hand: waiting in the queue, or being answered now. */
function personaStatus(threadId: string, rootId: number): AskStatus | null {
  const name = personaName();
  if (queueOf(threadId).items.some((item) => isAskFor(item.text, rootId))) {
    return { isQueued: true, text: copy.editor.comments.queued(name) };
  }

  const { status, blocks } = stateOf(threadId);
  const latest = [...blocks].reverse().find((block) => block.kind === 'user');
  const isAnswering = (status === 'running' || status === 'approval') && latest?.kind === 'user' && isAskFor(latest.text, rootId);

  return isAnswering ? { isQueued: false, text: copy.editor.comments.replying(name) } : null;
}

function expertStatus(name: string): AskStatus | null {
  const activity = chatSlots.members?.activityOf(name);
  if (!activity) {
    return null;
  }

  return { isQueued: activity === 'queued', text: activity === 'queued' ? copy.editor.comments.queued(name) : copy.editor.comments.replying(name) };
}

/** For each comment of a thread, what those it asked are doing about it. Nothing for one who has answered, or is not at work. */
export function askStatuses(threadId: string | null, thread: Comment, replies: Comment[], names: string[]): Map<number, AskStatus[]> {
  const statuses = new Map<number, AskStatus[]>();
  if (!threadId || thread.resolved) {
    return statuses;
  }

  const entries = [thread, ...replies].map((comment) => ({
    id: comment.id,
    isUser: comment.author === 'user',
    authorName: actorName(comment.author),
    body: comment.body
  }));
  for (const [entryId, asked] of unanswered(entries, names)) {
    const found = asked.map((name) => (name === personaName() ? personaStatus(threadId, thread.id) : expertStatus(name)));
    statuses.set(
      entryId,
      found.filter((status) => !!status)
    );
  }

  return statuses;
}
