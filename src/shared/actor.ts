/** Who made a change to a document, comment or file: the user, the persona (the chat's own agent), or another agent that works in the chat. */
export type Actor = 'user' | 'persona' | `agent:${string}`;

const AGENT = 'agent:';
/** What an agent was called before it was part of the core. Rows saved with it still read as agents. */
const OLD_AGENT = 'member:';

/** The actor of an agent that has a chat of its own, from that chat's thread id. */
export const agentActor = (agentThreadId: string): Actor => `${AGENT}${agentThreadId}`;

/** The agent's thread id for an agent actor, or null for any other actor. */
export function agentIdOf(actor: string): string | null {
  if (actor.startsWith(AGENT)) {
    return actor.slice(AGENT.length);
  }

  return actor.startsWith(OLD_AGENT) ? actor.slice(OLD_AGENT.length) : null;
}

/** Reads an actor stored as text. Old rows say 'agent', which is the persona; anything unknown is the persona too. */
export function toActor(raw: string | null | undefined): Actor {
  if (raw === 'user') {
    return 'user';
  }

  const agentId = typeof raw === 'string' ? agentIdOf(raw) : null;

  return agentId === null ? 'persona' : agentActor(agentId);
}
