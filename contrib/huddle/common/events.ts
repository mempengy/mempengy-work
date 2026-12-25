import type { Actor } from '../../../src/shared/actor';
import type { FeatureEvent } from '../../../src/shared/events';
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

/** The id the huddle tells chats by. */
export const HUDDLE_FEATURE = 'huddle';

/** The kinds that describe the moment: they are shown once and not saved with the chat. */
const MOMENTS: readonly HuddleEvent['type'][] = ['huddle_state', 'huddle_draft', 'huddle_replying'];

/** The huddle's event as the chat carries it: the envelope every feature's events share. */
export function toFeatureEvent(event: HuddleEvent): FeatureEvent {
  const { type, ...body } = event;
  const feature: FeatureEvent = { type: 'feature', feature: HUDDLE_FEATURE, name: type.slice('huddle_'.length), body };
  if (MOMENTS.includes(type)) {
    feature.isMoment = true;
  }

  if (event.type === 'huddle_marker') {
    feature.session = event.at === 'start' ? 'enter' : 'leave';
  }

  if (event.type === 'huddle_post') {
    feature.say = `[${event.name}]: ${event.text.trim()}`;
  }

  return feature;
}

/** The huddle's event inside an event of the chat, or undefined for any other. */
export function huddleEventOf(event: { type: string }): HuddleEvent | undefined {
  const { feature, name, body } = event as Partial<FeatureEvent>;

  return event.type === 'feature' && feature === HUDDLE_FEATURE ? ({ type: `huddle_${name}`, ...body } as HuddleEvent) : undefined;
}
