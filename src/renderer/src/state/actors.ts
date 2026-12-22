/** How the people and agents in a chat are named and coloured. */
import { memberIdOf, type Actor } from '../../../shared/actor';
import { huddle, memberNames } from '../huddle/state';
import { colorOf } from '../huddle/hat-colors';
import { copy } from '../../../themes/active';
import { personaName } from './settings';

/** Who a change is by, as the window names it. A member's name comes with the huddle work (T1.12); until then it says Member. */
export const actorName = (a: Actor, saved?: string) =>
  a === 'user' ? copy.chat.actor.you : a === 'persona' ? personaName() : (memberNames.value[memberIdOf(a) ?? ''] ?? saved ?? copy.huddle.member);

/** The colour an actor's messages wear: the persona's, a member's own hat colour, or the text colour for the user. */
export const actorColor = (a: Actor): string => {
  if (a === 'user') {
    return 'var(--foreground)';
  }

  if (a === 'persona') {
    return colorOf(1);
  }

  const m = huddle.value?.members.find((x) => x.threadId === memberIdOf(a));

  return m ? colorOf(m.color) : colorOf(2);
};
