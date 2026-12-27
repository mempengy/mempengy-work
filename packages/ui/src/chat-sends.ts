/**
 * Says when the user sends something to a chat, so that whatever shows that chat can react. The functions that send announce it,
 * and not the buttons and boxes that call them: a new place to send from then needs nothing of its own.
 */
import { useEffect, useRef } from 'preact/hooks';

type SendListener = (threadId: string) => void;

const listeners = new Set<SendListener>();

export function announceSend(threadId: string): void {
  for (const listener of listeners) {
    listener(threadId);
  }
}

/** Calls `listener` with the chat of every send from now on. Returns the undo. */
export function onSend(listener: SendListener): () => void {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

/** Brings a chat's scroller to the bottom whenever the user sends something to that chat. */
export function useFollowOnSend(threadId: string | null, follow: () => void): void {
  // The listener outlives a render, so it calls the newest one's function.
  const newestFollow = useRef(follow);
  newestFollow.current = follow;
  useEffect(
    () =>
      onSend((sentTo) => {
        if (sentTo === threadId) {
          newestFollow.current();
        }
      }),
    [threadId]
  );
}
