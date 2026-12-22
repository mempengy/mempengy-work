import { memberIdOf, type Actor } from '../../../shared/actor';
import { memberLook } from './looks';
import { MemberAvatar } from './MemberAvatar';

/** A member's penguin, small, for a label in the editor or in a claim. Empty for the user and the assistant. */
export function ActorMark({ actor, size = 14 }: { actor: Actor; size?: number }) {
  if (!memberIdOf(actor)) {
    return null;
  }

  const look = memberLook(actor);

  return <MemberAvatar initials={look.initials} color={look.color} size={size} avatar={look.avatar} />;
}
