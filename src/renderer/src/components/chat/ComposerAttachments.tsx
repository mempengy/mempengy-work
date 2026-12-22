import { X } from 'lucide-preact';
import { pending, removePending } from '@/attachments';
import { quotes, removeQuote } from '@/quotes';
import type { ThreadRow } from '../../../../shared/ipc';
import { Button } from '../ui/button';
import { AttachChip } from './attachment-chips';
import { clearFocus } from '../../huddle/mention';
import { focus } from '../../huddle/state';
import { copy } from '../../../../themes/active';

/** What goes with the message: the expert it talks to, the attached files and the quoted passages. */
export function ComposerAttachments({ thread, huddleLive }: { thread: ThreadRow | undefined; huddleLive: boolean }) {
  return (
    <>
      {focus.value && !huddleLive && thread && (
        <div class="flex px-3 pt-3">
          <span class="enter-soft inline-flex items-center gap-1 rounded-full bg-primary/10 py-0.5 pl-2.5 pr-1 text-xs text-primary">
            {copy.chat.focus.talkingTo(focus.value.name)}
            <Button
              variant="ghost"
              size="icon-xs"
              class="size-4 text-primary"
              aria-label={copy.chat.focus.stop(focus.value.name)}
              onClick={() => clearFocus(thread.id)}
            >
              <X size={10} />
            </Button>
          </span>
        </div>
      )}
      {pending.value.length > 0 && (
        <div class="flex flex-wrap gap-1.5 px-3 pt-3">
          {pending.value.map((attached) => (
            <AttachChip key={attached.att.id} a={attached.att} preview={attached.preview} onRemove={() => removePending(attached.att.id)} />
          ))}
        </div>
      )}
      {quotes.value.length > 0 && (
        <div class="flex flex-col gap-1.5 px-3 pt-3">
          {quotes.value.map((quote, i) => (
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
                onClick={() => removeQuote(i)}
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
