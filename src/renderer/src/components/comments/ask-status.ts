import { chatSlots } from '@/chat-slots';
import { queueOf, stateOf } from '@/agent';
import type { Comment } from '../../../../shared/ipc';
import { isAskFor } from '../../../../shared/comment-asks';
import { unanswered } from '../../../../shared/comment-rules';
import { actorName, personaName } from '../../state';

export interface AskStatus {
  name: string;
  isQueued: boolean;
}

/** Whether the chat's agent has this request in hand: waiting in the queue, or being answered now. */
function personaStatus(threadId: string, rootId: number): AskStatus | null {
  const name = personaName();
  if (queueOf(threadId).items.some((item) => isAskFor(item.text, rootId))) {
    return { name, isQueued: true };
  }

  const { status, blocks } = stateOf(threadId);
  const latest = [...blocks].reverse().find((block) => block.kind === 'user');
  const isAnswering = (status === 'running' || status === 'approval') && latest?.kind === 'user' && isAskFor(latest.text, rootId);

  return isAnswering ? { name, isQueued: false } : null;
}

function expertStatus(name: string): AskStatus | null {
  const activity = chatSlots.members?.activityOf(name);
  if (!activity) {
    return null;
  }

  return { name, isQueued: activity === 'queued' };
}

/** Who was asked in this thread and is at work on it or waiting to be. Nobody who has answered. */
export function askStatuses(threadId: string | null, thread: Comment, replies: Comment[], names: string[]): AskStatus[] {
  if (!threadId || thread.resolved) {
    return [];
  }

  const entries = [thread, ...replies].map((comment) => ({
    id: comment.id,
    isUser: comment.author === 'user',
    authorName: actorName(comment.author),
    body: comment.body
  }));
  const asked = [...unanswered(entries, names).values()].flat();

  return asked.map((name) => (name === personaName() ? personaStatus(threadId, thread.id) : expertStatus(name))).filter((status) => !!status);
}
