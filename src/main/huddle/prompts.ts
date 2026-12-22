import type { Actor } from '../../shared/actor'
import type { MessageRow } from './store'

/** What the huddle says to a member or the facilitator in its own voice. */
export const WRAP_UP = '[Huddle] Wrapping up. Finish the edit you are making, then call huddle_done with a one-line note. Start nothing new.'
export const SUMMARY_REQUEST = '[Huddle] The huddle has ended. Write the summary for the user with three headings: Decided, Still open (each disagreement, with who holds which view and why), Next. Do not call any tools.'

/**
 * How a waiting message reads to its recipient. Messages the huddle wrote itself already start with [Huddle] and are sent as they are;
 * a member's or the user's words get a line saying who said them.
 */
export function formatMessage(m: MessageRow, nameOf: (actor: Actor) => string): string {
  if (m.from === 'persona') return m.body
  const name = nameOf(m.from as Actor)
  // Named when they gave a nickname; "You says to you" would read wrong, so without one it stays "The user".
  if (m.from === 'user') return `[Huddle] ${name === 'You' ? 'The user' : name} says to you:\n${m.body}`
  if (m.rootId !== null) return `[Huddle] ${name} replied in thread ${m.rootId}:\n${m.body}`
  if (m.to !== null) return `[Huddle] ${name} asks you in thread ${m.id}${m.quote ? ` about "${m.quote}"` : ''}:\n${m.body}`
  return `[Huddle] ${name} posted:\n${m.body}`
}
