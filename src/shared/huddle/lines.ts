import type { Block } from '../transcript';

/**
 * The huddle talks to the facilitator through its chat: a member's post arrives as a "user" message that starts with [Huddle].
 * Those lines are not the user's words, so the chat must not draw them as the user's bubbles or count them as the user's messages.
 */
const PREFIX = '[Huddle] ';

export const isHuddleLine = (text: string): boolean => text.startsWith(PREFIX);

/**
 * Lines the chat does not draw: a member's post, question or reply (the floor already shows it as that member's message) and the
 * huddle's instructions to the facilitator (write the summary, a wrap-up, a resume), which are not for the user. Only a thread that
 * filled up is worth a note.
 */
export const isHuddleEcho = (text: string): boolean => isHuddleLine(text) && !/^\[Huddle\] Thread \d+ [^\n]*is full/.test(text);

/** What a line from the huddle says, for a quiet note in the chat: its first line, without the tag. */
export const huddleNoteText = (text: string): string => text.slice(PREFIX.length).split('\n')[0].trim();

/**
 * Everything in the facilitator's mind around a Huddle, as an expert's trace shows its own: what it was told, thought, asked, did and
 * said. The chat shows it silent by default; the trace shows it all, including the triage before the Huddle starts (picking and hatching
 * experts, questions to the user) and the report after it ends. A stretch of the chat counts when it runs from a real user message to
 * the next one and the Huddle is open at its start, starts inside it, or sends the facilitator a line. Only the band's own lines are
 * left out: the start and end markers, and the experts' messages, which the chat already shows.
 */
export function moderatorBlocks(blocks: Block[]): Block[] {
  const out: Block[] = [];
  let inHuddle = false;
  let seg: Block[] = [];
  let keep = false;
  const flush = () => {
    if (keep) {
      out.push(...seg);
    }

    seg = [];
  };

  for (const block of blocks) {
    if (block.kind === 'user' && !isHuddleLine(block.text)) {
      flush();
      keep = inHuddle;
    }

    if (block.kind === 'huddle_marker') {
      inHuddle = block.at === 'start';
      keep = true;
    } else if (block.kind === 'user' && isHuddleLine(block.text)) {
      keep = true;
      seg.push(block);
    } else if (block.kind !== 'huddle_post' && block.kind !== 'huddle_roster') {
      seg.push(block);
    }
  }

  flush();

  return out;
}
