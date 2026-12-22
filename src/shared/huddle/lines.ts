import type { Block } from '../transcript'

/**
 * The huddle talks to the facilitator through its chat: a member's post arrives as a "user" message that starts with [Huddle].
 * Those lines are not the user's words, so the chat must not draw them as the user's bubbles or count them as the user's messages.
 */
const PREFIX = '[Huddle] '

export const isHuddleLine = (text: string): boolean => text.startsWith(PREFIX)

/**
 * Lines the chat does not draw: a member's post, question or reply (the floor already shows it as that member's message) and the
 * huddle's instructions to the facilitator (write the summary, a wrap-up, a resume), which are not for the user. Only a thread that
 * filled up is worth a note.
 */
export const isHuddleEcho = (text: string): boolean => isHuddleLine(text) && !/^\[Huddle\] Thread \d+ [^\n]*is full/.test(text)

/** What a line from the huddle says, for a quiet note in the chat: its first line, without the tag. */
export const huddleNoteText = (text: string): string => text.slice(PREFIX.length).split('\n')[0].trim()

/**
 * The facilitator's whole conversation inside huddles, as an expert's trace shows its own: what it was told, thought, did and said. Only
 * the band's own lines are left out: the start and end markers, and the experts' messages, which the chat already shows.
 */
export function moderatorBlocks(blocks: Block[]): Block[] {
  let inHuddle = false
  const out: Block[] = []
  for (const b of blocks) {
    if (b.kind === 'huddle_marker') inHuddle = b.at === 'start'
    else if (inHuddle && b.kind !== 'huddle_post') out.push(b)
  }
  return out
}
