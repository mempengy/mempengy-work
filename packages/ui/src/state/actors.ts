/** How the people and agents in a chat are named and coloured. */
import { agentIdOf, type Actor } from '@mempengy/shared/actor';
import { agentLook, PERSONA_COLOR } from '../actors/looks';
import { chatSlots } from '../chat-slots';
import { copy } from '@mempengy/themes/active';
import { personaName } from './settings';

/** Who a change is by, as the window names it. A member nobody knows any more keeps the name saved with the change, or is just a member. */
export const actorName = (actor: Actor, saved?: string) => {
  if (actor === 'user') {
    return copy.chat.actor.you;
  }

  return actor === 'persona' ? personaName() : (chatSlots.agents?.nameOf(agentIdOf(actor) ?? '') ?? saved ?? copy.claims.agent);
};

/** The colour an actor's messages wear: the persona's, a member's own, or the text colour for the user. */
export const actorColor = (actor: Actor): string => {
  if (actor === 'user') {
    return 'var(--foreground)';
  }

  return actor === 'persona' ? PERSONA_COLOR : agentLook(actor).color;
};
