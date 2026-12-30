import { LET_GO, REVEAL_ROW } from './reveal-row';
import type { ReplyQuoteInfo } from '../../chat-slots';
import { copy } from '@mempengy/themes/active';

/**
 * Brings an element of the transcript around `from` into view. A long transcript draws only the rows near the view, so for one
 * that is not drawn it is asked to draw the row of the block.
 */
export function revealInTranscript(from: HTMLElement, selector: string, blockId: number | undefined) {
  from.dispatchEvent(new CustomEvent(LET_GO, { bubbles: true })); // or a reply being written would pull the view back down
  for (let scope = from.parentElement; scope; scope = scope.parentElement) {
    const target = scope.querySelector(selector);
    if (target) {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });

      return;
    }

    if (scope.hasAttribute('data-drawn-rows')) {
      break; // further out are other transcripts, whose blocks have numbers of their own
    }
  }

  if (blockId !== undefined) {
    from.dispatchEvent(new CustomEvent(REVEAL_ROW, { bubbles: true, detail: blockId }));
  }
}

/** A quoted message above the one that answers it: who wrote it and its first line. A click goes to it. */
export function QuoteButton({ name, text, color, onClick }: { name: string; text: string; color?: string; onClick: (from: HTMLElement) => void }) {
  return (
    <button
      type="button"
      className="my-1 block w-full border-l-[3px] border-primary/50 bg-muted/60 px-2.5 py-1 text-left"
      style={{ borderColor: color }}
      title={copy.agents.jumpToQuoted}
      onClick={(e) => onClick(e.currentTarget)}
    >
      <span className="block text-xs font-medium" style={{ color }}>
        {name}
      </span>
      <span className="block truncate text-[13px] text-muted-foreground">{text}</span>
    </button>
  );
}

/** The user's message a reply answers. */
export function ReplyQuote({ quote }: { quote: ReplyQuoteInfo }) {
  return (
    <QuoteButton
      name={copy.chat.user.you}
      text={quote.text}
      onClick={(from) => revealInTranscript(from, `[data-block-id="${quote.blockId}"]`, quote.blockId)}
    />
  );
}
