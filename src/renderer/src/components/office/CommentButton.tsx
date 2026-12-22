import { MessageSquarePlus } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { sendMessage, stateOf } from '@/agent';
import { api } from '@/api';
import { notice } from '@/state';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { comments, commentsOpen, focusedComment, loadComments } from '../doc-comments';
import type { PaneProps } from './types';
import { personaName } from '../../state';
import { copy } from '../../../../themes/active';

/**
 * A toolbar button that comments on what is selected in an office editor (`current` names it: a cell, a slide). The thread is the same kind a
 * document has, so the agent can see it, reply, and change the file.
 */
export function CommentButton({ comment, label, current }: { comment: NonNullable<PaneProps['comment']>; label: string; current: () => string }) {
  const [open, setOpen] = useState(false);
  const [quote, setQuote] = useState('');
  const [text, setText] = useState('');
  const [ask, setAsk] = useState(true);
  const has = comments.value.some((comment) => comment.parentId === null && !comment.resolved && comment.quote === quote);
  useEffect(() => {
    if (open) {
      return;
    }

    const read = () => setQuote(current());
    read();
    const timer = setInterval(read, 400);

    return () => clearInterval(timer);
    // oxlint-disable-next-line react/exhaustive-deps -- `current` is a new function every render; the poll restarts only when the box opens or closes
  }, [open]);
  const submit = async () => {
    if (!quote || !text.trim()) {
      return;
    }

    const created = await api.comments.add(comment.threadId, comment.docId, quote, text.trim());
    await loadComments(comment.threadId, comment.docId);
    commentsOpen.value = true;
    focusedComment.value = created.id;
    setOpen(false);
    setText('');
    const busy = ['running', 'approval'].includes(stateOf(comment.threadId).status);
    if (ask && busy) {
      notice.value = copy.editor.comments.busy(personaName());
    } else if (ask) {
      void sendMessage(copy.editor.comments.askOn(created.id, quote, created.body));
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(isOpen) => {
        if (isOpen) {
          setQuote(current());
        }

        setOpen(isOpen);
      }}
    >
      <Tip label={label}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            onMouseDown={(e) => e.preventDefault()}
            class={cn('size-9', has && 'bg-accent text-foreground')}
          >
            <MessageSquarePlus size={18} />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent class="w-80 p-2" align="end" side="top">
        <div class="mb-1.5 border-l-2 border-primary/50 pl-2 text-[11px] text-muted-foreground">{quote || copy.editor.comments.selectFirst}</div>
        <textarea
          autoFocus
          rows={3}
          value={text}
          placeholder={copy.editor.comments.placeholder}
          class="w-full resize-none rounded-md border bg-background p-2 text-[13px] caret-primary outline-none transition-colors focus:border-foreground/30 dark:focus:border-highlight/25"
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              void submit();
            }
          }}
        />
        <div class="mt-1.5 flex items-center gap-1.5">
          <label class="flex min-w-0 flex-1 cursor-pointer select-none items-center gap-1.5 text-[11px] text-muted-foreground">
            <Checkbox checked={ask} onChange={(e) => setAsk((e.target as HTMLInputElement).checked)} />
            <span class="truncate">{copy.editor.comments.askRespond(personaName())}</span>
          </label>
          <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
            {copy.common.cancel}
          </Button>
          <Button size="sm" disabled={!quote || !text.trim()} onClick={() => void submit()}>
            {copy.editor.comments.comment}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
