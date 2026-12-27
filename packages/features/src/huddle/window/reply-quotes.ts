import { huddleBlockOf } from '@mempengy/shared/features/huddle/common/blocks';
import type { Block } from '@mempengy/shared/feature-api/shared';
import { isHuddleLine, quotedText } from '@mempengy/shared/features/huddle/common/lines';
import { mentionedMembers } from '@mempengy/shared/features/huddle/common/mentions';
import { type ReplyQuoteInfo, splitQuotes } from '@mempengy/feature-api/renderer';

type UserBlock = Extract<Block, { kind: 'user' }>;

const quoteOf = ({ id, text }: UserBlock): ReplyQuoteInfo => ({ blockId: id, text: quotedText(splitQuotes(text).question || text) });

/**
 * The replies that quote the user, by block id. An expert's post says which message it answers. The persona's does not: its first
 * words after a message that names it with @ answer that message, unless the user has said something else since.
 */
export function findReplyQuotes(blocks: Block[], personaName: string): Map<number, ReplyQuoteInfo> {
  const quotes = new Map<number, ReplyQuoteInfo>();
  const said: UserBlock[] = [];
  let namingPersona: UserBlock | undefined;
  for (const block of blocks) {
    const post = huddleBlockOf(block);
    if (block.kind === 'user') {
      said.push(block);
      if (!isHuddleLine(block.text)) {
        namingPersona = mentionedMembers(block.text, [{ name: personaName }]).length ? block : undefined;
      }
    } else if (block.kind === 'text' && namingPersona) {
      quotes.set(block.id, quoteOf(namingPersona));
      namingPersona = undefined;
    } else if (post?.kind === 'huddle_post' && post.answers !== undefined && !post.quote) {
      const answered = said[post.answers];
      if (answered) {
        quotes.set(block.id, quoteOf(answered));
      }
    }
  }

  return quotes;
}
