import { memberIdOf, type Actor } from '../../../shared/actor';
import { copy } from '../../../themes/active';
import { chatSlots, type Claim, type Look } from '../chat-slots';
import { personaName } from '../state/settings';
import { colorOf } from './colors';

/** The initials for a name: its first letter and the first letter of the next word, or the first two letters. */
export const initialsOf = (name: string): string => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }

  return name.slice(0, 2).toUpperCase();
};

/** The persona's look is a member's look: a penguin in its own colour and a headset, in every place a member shows. */
export const PERSONA_COLOR = colorOf(1);
export const personaLook = () => {
  const name = personaName();

  return { initials: initialsOf(name), color: PERSONA_COLOR, name, avatar: { headwear: 'headset', outfit: 'none' } };
};

/** How a member is shown: the feature it belongs to knows; without one it is a member with no name. */
export const memberLook = (actor: Actor): Look => {
  const name = copy.huddle.member;

  return chatSlots.members?.lookOf(memberIdOf(actor) ?? '') ?? { name, initials: initialsOf(name), color: colorOf(2) };
};

/** Whether this is a member the open chat has. A fork's documents may name one it does not. */
export const isMemberHere = (actor: Actor): boolean => !!chatSlots.members?.nameOf(memberIdOf(actor) ?? '');

/** The parts of a document agents work on now. */
export const releaseClaim = (claim: Claim) => chatSlots.members?.release(claim);

export const claimsOn = (threadId: string | null, artifactId: number): Claim[] =>
  (chatSlots.members?.claims(threadId) ?? []).filter((claim) => claim.artifactId === artifactId);
