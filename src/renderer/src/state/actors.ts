/** How the people and agents in a chat are named and coloured. */
import { memberIdOf, type Actor } from '../../../shared/actor';
import { huddle, memberNames } from '../huddle/state';
import { colorOf } from '../huddle/hat-colors';
import { copy } from '../../../themes/active';
import { personaName } from './settings';

/** Who a change is by, as the window names it. A member's name comes with the huddle work (T1.12); until then it says Member. */
export const actorName = (actor: Actor, saved?: string) => {
  if (actor === 'user') {
    return copy.chat.actor.you;
  }

  return actor === 'persona' ? personaName() : (memberNames.value[memberIdOf(actor) ?? ''] ?? saved ?? copy.huddle.member);
};

/** The colour an actor's messages wear: the persona's, a member's own hat colour, or the text colour for the user. */
export const actorColor = (actor: Actor): string => {
  if (actor === 'user') {
    return 'var(--foreground)';
  }

  if (actor === 'persona') {
    return colorOf(1);
  }

  const member = huddle.value?.members.find((item) => item.threadId === memberIdOf(actor));

  return member ? colorOf(member.color) : colorOf(2);
};
