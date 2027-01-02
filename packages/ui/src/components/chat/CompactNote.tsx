import { ChevronRight, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Block } from '@mempengy/shared/transcript';
import { cn } from '@/lib/utils';
import { FadeText } from '../Markdown';
import { Separator } from '../ui/separator';
import { Caret, Collapse } from '../ui/motion';
import { useEnter } from './enter';
import { ElapsedTime } from './ElapsedTime';
import { copy } from '@mempengy/themes/active';

export function CompactNote({ b }: { b: Extract<Block, { kind: 'compacted' }> }) {
  const [open, setOpen] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const enter = useEnter(b.id);
  const streaming = !!b.streaming;
  const hasSummary = !!b.summary?.trim();

  useEffect(() => {
    if (!streaming || !open) {
      return;
    }

    const timer = setInterval(() => body.current && (body.current.scrollTop = body.current.scrollHeight), 120);

    return () => clearInterval(timer);
  }, [streaming, open]);

  return (
    <div className={enter}>
      <div className="flex items-center gap-3 py-1 text-xs text-muted-foreground">
        <Separator className="flex-1" />
        <button
          type="button"
          disabled={!hasSummary}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          title={streaming ? copy.chat.compact.runningDetail : copy.chat.compact.doneDetail}
          className="flex items-center gap-1.5 transition-colors enabled:hover:text-foreground"
        >
          {streaming && <Loader2 size={12} className="shrink-0 animate-spin text-primary" />}
          {streaming ? <span className="shimmer font-medium">{copy.chat.status.summarizing}</span> : <span>{copy.chat.compact.done}</span>}
          {streaming && <ElapsedTime startedAt={b.startedAt} />}
          {hasSummary && <ChevronRight size={11} className={cn('transition-transform duration-200', open && 'rotate-90')} />}
        </button>
        <Separator className="flex-1" />
      </div>
      {hasSummary && (
        <Collapse open={open} shouldUnmountClosed>
          <div
            ref={body}
            className="mb-1 max-h-56 select-text overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
          >
            {streaming ? (
              <>
                <FadeText text={b.summary!} streaming />
                <Caret />
              </>
            ) : (
              b.summary
            )}
          </div>
        </Collapse>
      )}
    </div>
  );
}
