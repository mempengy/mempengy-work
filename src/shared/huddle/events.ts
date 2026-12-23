import type { Actor } from '../actor';
import type { HuddleInfo } from './types';

/** The message a reply answers, as it is shown above the reply. */
export interface HuddleQuote {
  messageId: number;
  name: string;
  text: string;
}

/** What a huddle tells a chat. They join the app's event union, so a chat's stream carries them like any other event. */
export type HuddleEvent =
  | { type: 'huddle_state'; huddle: HuddleInfo | null } // the huddle in this chat, as it is now (not persisted)
  | {
      type: 'huddle_post';
      from: Actor;
      name: string;
      text: string;
      mentions: string[];
      /** The message's number in its huddle, so a later reply can point back to it. */ messageId?: number;
      /** What a reply in a member thread answers. */ quote?: HuddleQuote;
      /** The user's message this answers, as its place among the chat's user messages. */ answers?: number;
    } // a message on the huddle floor or in a member thread (saved, so it stays in the transcript)
  // A member's message while it is still being written. It is shown in the chat the huddle works in. `done` clears it. Not persisted.
  | { type: 'huddle_replying'; names: string[] } // the experts the user asked who have not replied yet, in the order asked (not persisted)
  | { type: 'huddle_draft'; from: Actor; name: string; text: string; to?: string; done?: boolean }
  | { type: 'huddle_roster'; change: 'joined' | 'left'; name: string } // an expert joined or left a huddle that had begun (saved)
  | { type: 'huddle_stopped'; names: string[] } // the user stopped these experts before they answered a follow-up (saved)
  | {
      type: 'huddle_marker';
      at: 'start' | 'end';
      huddleId: string;
      /** What the huddle is for (on start). */ goal?: string;
      /** A short title for it (on start), when the persona proposed one. */ title?: string;
      /** When it happened, for how long it ran. */ ts?: number;
    }; // a huddle began or ended in this chat (saved)

/** The events not saved with a chat: they describe the moment. */
export const HUDDLE_NOT_SAVED = ['huddle_state', 'huddle_draft', 'huddle_replying'] as const satisfies readonly HuddleEvent['type'][];
