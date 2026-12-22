/** Who made a change to a document, comment or file: the user, the persona (the chat's own agent), or a huddle member. */
export type Actor = 'user' | 'persona' | `member:${string}`;

const MEMBER = 'member:';

/** The actor of a huddle member, from its own chat's thread id. */
export const memberActor = (memberThreadId: string): Actor => `${MEMBER}${memberThreadId}`;

/** The member's thread id for a member actor, or null for any other actor. */
export function memberIdOf(actor: string): string | null {
  return actor.startsWith(MEMBER) ? actor.slice(MEMBER.length) : null;
}

/** Reads an actor stored as text. Old rows say 'agent', which is the persona; anything unknown is the persona too. */
export function toActor(raw: string | null | undefined): Actor {
  if (raw === 'user') {
    return 'user';
  }

  if (typeof raw === 'string' && raw.startsWith(MEMBER)) {
    return raw as Actor;
  }

  return 'persona';
}
