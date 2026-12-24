import { chatSlots } from '@/chat-slots';
import { queueOf, stateOf } from '@/agent';
import type { Comment } from '../../../../shared/ipc';
import { isAskFor } from '../../../../shared/comment-asks';
import { unanswered } from '../../../../shared/comment-rules';
import { actorName, personaName } from '../../state';

export interface AskStatus {
  name: string;
  state: 'replying' | 'queued' | 'waiting' | 'stopped';
}

/** What the chat's agent is doing about this request: in the queue, at work, waiting on the user, or stopped short of an answer. */
function personaStatus(threadId: string, rootId: number): AskStatus | null {
  const name = personaName();
  if (queueOf(threadId).items.some((item) => isAskFor(item.text, rootId))) {
    return { name, state: 'queued' };
  }

  const { status, blocks } = stateOf(threadId);
  const latest = [...blocks].reverse().find((block) => block.kind === 'user');
  if (latest?.kind !== 'user' || !isAskFor(latest.text, rootId) || status === 'idle') {
    return null;
  }

  const states = { running: 'replying', approval: 'waiting', stopped: 'stopped', error: 'stopped' } as const;

  return { name, state: states[status] };
}

function expertStatus(threadId: string, name: string): AskStatus | null {
  const activity = chatSlots.members?.activityOf(threadId, name);
  if (!activity) {
    return null;
  }

  return { name, state: activity };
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

  return asked.map((name) => (name === personaName() ? personaStatus(threadId, thread.id) : expertStatus(threadId, name))).filter((status) => !!status);
}
