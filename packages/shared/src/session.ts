import type { Attachment } from './attachments';
import type { AgentEvent } from './events';
import type { Queue } from './queue';
import { applyEvent, applyUser, type Status, type TState } from './transcript';

/**
 * The wire protocol for live chats. The main process owns each chat's state; a window asks for a snapshot, then applies
 * the deltas that follow. A delta's `seq` says where it falls, so a window that missed one knows to ask again.
 */

export type SessionItem =
  | { kind: 'user'; text: string; attachments?: Attachment[]; quiet?: boolean; replyTo?: string }
  | { kind: 'event'; event: AgentEvent }
  /** The queue of waiting messages changed. */
  | { kind: 'queue'; queue: Queue }
  /** The chat's history changed under the window (a rewind): replace what it has. */
  | { kind: 'reset'; state: TState };

export interface ChatDelta {
  threadId: string;
  /** Position in the chat's sequence: the snapshot's `seq` plus one for the first delta after it. */
  seq: number;
  /** When it happened (ms), taken in main so every window folds the same times. */
  at: number;
  /** Not part of the chat's state (a section being drafted, a new title): shown or acted on, never folded or counted. `seq` is then the latest one. */
  transient?: boolean;
  item: SessionItem;
}

export interface ChatSnapshot {
  state: TState;
  seq: number;
}

/** A chat that is working right now, listed when a window attaches so it can pick up runs already under way. */
export interface LiveChat {
  threadId: string;
  status: Status;
}

/** The one place a delta turns into state. Main and every window use it, so they cannot disagree. */
export function foldItem(state: TState, item: SessionItem, at: number): TState {
  switch (item.kind) {
    case 'user':
      return applyUser(state, item.text, item.attachments, at, item.quiet, item.replyTo);
    case 'event':
      return applyEvent(state, item.event, at);
    case 'queue':
      return { ...state, queue: item.queue };
    case 'reset':
      return item.state;
  }
}
