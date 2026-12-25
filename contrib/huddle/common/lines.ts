import type { Block } from '../../../src/feature-api/shared';
import { huddleBlockOf } from './blocks';

/**
 * The huddle talks to the facilitator through its chat: a member's post arrives as a "user" message that starts with [Huddle].
 * Those lines are not the user's words, nor meant for the user, so the chat does not draw them or count them as the user's messages.
 */
const PREFIX = '[Huddle] ';

export const isHuddleLine = (text: string): boolean => text.startsWith(PREFIX);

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

    const own = huddleBlockOf(block);
    if (own?.kind === 'huddle_marker') {
      inHuddle = own.at === 'start';
      keep = true;
    } else if (block.kind === 'user' && isHuddleLine(block.text)) {
      keep = true;
      seg.push(block);
    } else if (own?.kind !== 'huddle_post' && own?.kind !== 'huddle_roster') {
      seg.push(block);
    }
  }

  flush();

  return out;
}

/** Markdown that must start its own line: a heading, quote, table, list or code fence. */
const STARTS_BLOCK = /^(#|>|\||```|[-*+] |\d+\. )/;

/**
 * A member's message as the chat shows it: one sent to a member who is not named in it begins with their @name. A reply that quotes
 * what it answers already says who it is for.
 */
export function addressedText({ text, mentions, quote }: { text: string; mentions: string[]; quote?: unknown }): string {
  const [recipient] = mentions;
  if (quote || !recipient || text.toLowerCase().includes(`@${recipient.toLowerCase()}`)) {
    return text;
  }

  return `@${recipient}${STARTS_BLOCK.test(text) ? '\n\n' : ' '}${text}`;
}

const QUOTE_LENGTH = 200;

/** A message cut to what a quote shows: one line, with document links written as their titles. */
export function quotedText(body: string): string {
  const plain = body
    .replace(/\[\[doc:\d+\|([^\]]*)\]\]/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  return plain.length > QUOTE_LENGTH ? `${plain.slice(0, QUOTE_LENGTH).trimEnd()}…` : plain;
}
