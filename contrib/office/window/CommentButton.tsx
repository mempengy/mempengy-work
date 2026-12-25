import { MessageSquarePlus } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { Button } from '../../../src/renderer/src/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../../src/renderer/src/components/ui/popover';
import { Tip } from '../../../src/renderer/src/components/ui/tooltip';
import { cn } from '../../../src/renderer/src/lib/utils';
import { CommentDraft } from '../../../src/renderer/src/components/comments/CommentDraft';
import { addComment } from '../../../src/renderer/src/components/comments/add-comment';
import type { PaneProps } from './types';
import { useCommentsStore } from '../../../src/renderer/src/components/pane-view';

/**
 * A toolbar button that comments on what is selected in an office editor (`current` names it: a cell, a slide). The thread is the same kind a
 * document has, so the agent can see it, reply, and change the file.
 */
export function CommentButton({ comment, label, current }: { comment: NonNullable<PaneProps['comment']>; label: string; current: () => string }) {
  const store = useCommentsStore();
  const { comments } = store;
  const [open, setOpen] = useState(false);
  const [quote, setQuote] = useState('');
  const [text, setText] = useState('');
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

    await addComment({
      store,
      id: comment.threadId,
      doc: comment.docId,
      quote,
      body: text.trim(),
      onAdded: () => {
        setOpen(false);
        setText('');
      }
    });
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
        <CommentDraft quote={quote} text={text} onText={setText} onCancel={() => setOpen(false)} onAdd={() => void submit()} />
      </PopoverContent>
    </Popover>
  );
}
