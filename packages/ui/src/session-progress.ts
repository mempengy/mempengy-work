import type { Attachment } from '@mempengy/shared/attachments';
import type { SubmitResult } from '@mempengy/shared/ipc';
import { signal } from '@preact/signals-react';
import { setWorkspaceStarting, showPreparation, workspaceStarting } from './tool-drafts';

/** A user message shown in the transcript before the container confirms it with a real `user` delta. */
export interface PendingBubble {
  /** Negative local ID so it never collides with persisted transcript block IDs. */
  id: number;
  text: string;
  attachments: Attachment[];
  at: number;
  /** Set when this bubble came from clicking "Send now" on a queued message while idle or starting. */
  fromQueueId?: string;
}

/** The messages this window is having delivered, by chat, and whether the connection that tells how they get on was lost meanwhile. */
const submissions = signal<Record<string, { isCutOff: boolean }>>({});

/** Optimistic user bubbles waiting for the container's real `user` delta, in send order per chat. */
const pendingBubbles = signal<Record<string, PendingBubble[]>>({});

/** Chats whose optimistic user bubble was just replaced by a real `user` block, waiting for `run_start` to arrive. */
const awaitingRuns = signal<Record<string, true>>({});

/** Real transcript block IDs that replaced an already-visible pending bubble and must not replay their entrance animation. */
const settledBlocks = new Map<string, Set<number>>();

let nextPendingId = -1;

/** Whether `blockId` in `threadId` replaced a pending bubble that was already rendered on screen. */
export const isSettledBlock = (threadId: string | null | undefined, blockId: number): boolean =>
  !!threadId && (settledBlocks.get(threadId)?.has(blockId) ?? false);

/** Whether a chat's user message just arrived and we are bridging the brief gap before `run_start`. */
export const isAwaitingRun = (threadId: string | null): boolean => !!threadId && threadId in awaitingRuns.value;

export function clearAwaitingRun(threadId: string): void {
  if (!(threadId in awaitingRuns.peek())) {
    return;
  }

  const { [threadId]: _, ...others } = awaitingRuns.peek();
  awaitingRuns.value = others;
}

/** Moves optimistic bubbles from a new-chat draft key to the materialized thread ID without changing their IDs. */
export function movePendingBubbles(fromKey: string, toThreadId: string): void {
  const current = pendingBubbles.peek();
  const moved = current[fromKey];
  if (!moved?.length) {
    return;
  }

  const { [fromKey]: _, ...rest } = current;
  pendingBubbles.value = { ...rest, [toThreadId]: [...(rest[toThreadId] ?? []), ...moved] };
}

/** Whether a message of this window's is on its way to the chat, and not taken yet. */
export const isBeingSent = (threadId: string | null): boolean => !!threadId && threadId in submissions.value;

/** Whether a chat is currently starting its session or preparing its project/work. */
export function isPreparingSession(threadId: string | null): boolean {
  if (!threadId) {
    return false;
  }

  const phase = workspaceStarting.value[threadId]?.phase;

  return isBeingSent(threadId) || (!!phase && phase !== 'failed');
}

/** Whether a chat is starting its session or handing off its first message to a run (not failed). */
export function isStartingRun(threadId: string | null): boolean {
  if (!threadId) {
    return false;
  }

  if (isPreparingSession(threadId)) {
    return true;
  }

  const phase = workspaceStarting.value[threadId]?.phase;

  return phase !== 'failed' && (hasPendingBubbles(threadId) || isAwaitingRun(threadId));
}

/** Optimistic user bubbles currently shown in this chat's transcript. */
export const pendingBubblesOf = (threadId: string | null): PendingBubble[] => (threadId ? (pendingBubbles.value[threadId] ?? []) : []);

export const hasPendingBubbles = (threadId: string | null): boolean => pendingBubblesOf(threadId).length > 0;

/** Queue item IDs that have already been promoted into transcript bubbles while starting. */
export function pendingQueueIdsOf(threadId: string | null): Set<string> {
  const ids = new Set<string>();
  for (const bubble of pendingBubblesOf(threadId)) {
    if (bubble.fromQueueId) {
      ids.add(bubble.fromQueueId);
    }
  }

  return ids;
}

export function addPendingBubble(threadId: string, bubble: Omit<PendingBubble, 'id'>): PendingBubble {
  const current = pendingBubbles.peek()[threadId] ?? [];
  if (bubble.fromQueueId) {
    const existing = current.find((item) => item.fromQueueId === bubble.fromQueueId);
    if (existing) {
      return existing;
    }
  }

  const created: PendingBubble = { id: nextPendingId--, ...bubble };
  pendingBubbles.value = { ...pendingBubbles.peek(), [threadId]: [...current, created] };

  return created;
}

export function removePendingBubble(threadId: string, bubbleId: number): void {
  const current = pendingBubbles.peek()[threadId];
  if (!current?.length) {
    return;
  }

  const rest = current.filter((item) => item.id !== bubbleId);
  if (rest.length === current.length) {
    return;
  }

  if (rest.length) {
    pendingBubbles.value = { ...pendingBubbles.peek(), [threadId]: rest };
  } else {
    const { [threadId]: _, ...others } = pendingBubbles.peek();
    pendingBubbles.value = others;
  }
}

/** Drops the oldest pending bubble once the container's real `user` block arrives (or several after a snapshot sync). */
export function consumePendingBubbles(threadId: string, count = 1, settledBlockIds?: number[], isIdle = false): void {
  if (count <= 0) {
    return;
  }

  const current = pendingBubbles.peek()[threadId];
  if (!current?.length) {
    return;
  }

  const consumed = Math.min(count, current.length);
  if (settledBlockIds?.length) {
    let settled = settledBlocks.get(threadId);
    if (!settled) {
      settled = new Set<number>();
      settledBlocks.set(threadId, settled);
    }

    for (const blockId of settledBlockIds.slice(0, consumed)) {
      settled.add(blockId);
    }
  }

  if (isIdle && !(threadId in awaitingRuns.peek())) {
    awaitingRuns.value = { ...awaitingRuns.peek(), [threadId]: true };
  }

  const rest = current.slice(count);
  if (rest.length) {
    pendingBubbles.value = { ...pendingBubbles.peek(), [threadId]: rest };
  } else {
    const { [threadId]: _, ...others } = pendingBubbles.peek();
    pendingBubbles.value = others;
  }
}

export function clearPendingBubbles(threadId: string): void {
  clearAwaitingRun(threadId);
  if (!(threadId in pendingBubbles.peek())) {
    return;
  }

  const { [threadId]: _, ...others } = pendingBubbles.peek();
  pendingBubbles.value = others;
}

const isPrepared = (threadId: string) => {
  const phase = workspaceStarting.value[threadId]?.phase;

  return !!phase && phase !== 'failed';
};

/**
 * Follows a message until the server has answered for it, so that the line about the session goes even when the word that ends it was
 * lost: away when the message was taken, and to a failure, with a button to try again, when the request failed.
 */
function ensurePendingBubble(threadId: string, pending?: PendingBubble | Omit<PendingBubble, 'id'>): PendingBubble | undefined {
  if (!pending) {
    return undefined;
  }

  return 'id' in pending ? pending : addPendingBubble(threadId, pending);
}

export async function followSubmission(
  threadId: string,
  submit: () => Promise<SubmitResult>,
  pending?: PendingBubble | Omit<PendingBubble, 'id'>
): Promise<SubmitResult> {
  const bubble = ensurePendingBubble(threadId, pending);
  const submission = { isCutOff: false };
  submissions.value = { ...submissions.peek(), [threadId]: submission };
  try {
    const outcome = await submit();
    if (outcome === 'queued') {
      if (bubble) {
        removePendingBubble(threadId, bubble.id);
      }

      return outcome;
    }

    if (bubble && (outcome === 'notSent' || outcome === 'taken' || outcome === 'queueFull')) {
      removePendingBubble(threadId, bubble.id);
    }

    // One that was not sent may have found another window's under way, whose line stays.
    if (outcome !== 'notSent' || submission.isCutOff) {
      setWorkspaceStarting(threadId, null);
    }

    return outcome;
  } catch (error) {
    if (isPrepared(threadId)) {
      showPreparation(threadId, 'failed', Date.now());
    } else if (bubble) {
      removePendingBubble(threadId, bubble.id);
    }

    throw error;
  } finally {
    const { [threadId]: current, ...others } = submissions.peek();
    if (current === submission) {
      submissions.value = others;
    }
  }
}

/** The connection that tells of the chats `isAffected` names was lost. A message this window still has a request for is told by its answer. */
export function losePreparations(isAffected: (threadId: string) => boolean = () => true): void {
  for (const threadId of Object.keys(workspaceStarting.value).filter(isAffected)) {
    const submission = submissions.peek()[threadId];
    if (submission) {
      submission.isCutOff = true;
    } else if (isPrepared(threadId)) {
      showPreparation(threadId, 'failed', Date.now());
    }
  }
}
