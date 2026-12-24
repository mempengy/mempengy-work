import { X } from 'lucide-preact';
import { pendingOf, removePending } from '@/attachments';
import { quotesOf, removeQuote } from '@/quotes';
import { Button } from '../ui/button';
import { AttachChip } from './attachment-chips';
import { chatSlots } from '../../chat-slots';
import { copy } from '../../../../themes/active';
import { useComposerKey } from '@/pane-context';

/** What goes with the message: who it is for when a feature says so, the attached files and the quoted passages. */
export function ComposerAttachments({ threadId }: { threadId: string | undefined }) {
  const { ComposerChip } = chatSlots;
  const key = useComposerKey();
  const pending = pendingOf(key);
  const quotes = quotesOf(key);

  return (
    <>
      {ComposerChip && threadId && <ComposerChip threadId={threadId} />}
      {pending.length > 0 && (
        <div class="flex flex-wrap gap-1.5 px-3 pt-3">
          {pending.map((attached) => (
            <AttachChip key={attached.att.id} a={attached.att} preview={attached.preview} onRemove={() => removePending(key, attached.att.id)} />
          ))}
        </div>
      )}
      {quotes.length > 0 && (
        <div class="flex flex-col gap-1.5 px-3 pt-3">
          {quotes.map((quote, i) => (
            <div
              key={quote.text + i}
              class="enter-soft group/q flex items-start gap-2 rounded-md border-l-2 border-primary/50 bg-muted/60 py-1.5 pl-2.5 pr-1.5 text-xs text-muted-foreground"
            >
              <div class="min-w-0 flex-1">
                {quote.from && <div class="mb-0.5 text-[11px] font-medium uppercase tracking-wide opacity-70">{quote.from}</div>}
                <div class="line-clamp-2 whitespace-pre-wrap">{quote.text}</div>
              </div>
              <Button
                variant="ghost"
                size="icon-xs"
                class="text-foreground shrink-0"
                aria-label={copy.chat.composer.removeQuote}
                onClick={() => removeQuote(key, i)}
              >
                <X size={12} />
              </Button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
