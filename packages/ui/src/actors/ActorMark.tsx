import { agentIdOf, type Actor } from '@mempengy/shared/actor';
import { agentLook } from './looks';
import { MemberAvatar } from './MemberAvatar';

/** A member's penguin, small, for a label in the editor or in a claim. Empty for the user and the assistant. */
export function ActorMark({ actor, size = 14 }: { actor: Actor; size?: number }) {
  if (!agentIdOf(actor)) {
    return null;
  }

  const look = agentLook(actor);

  return <MemberAvatar initials={look.initials} color={look.color} size={size} avatar={look.avatar} />;
}
