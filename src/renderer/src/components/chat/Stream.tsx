import { ChevronRight } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { cn } from '@/lib/utils';
import { FadeText } from '../Markdown';
import { Caret, Collapse } from '../ui/motion';
import { useEnter } from './enter';

/** Streaming text, folded away unless the user opens it. The words fade in as they arrive. */
export function Stream({
  text,
  streaming,
  label,
  doneLabel,
  meta,
  id,
  children
}: {
  text: string;
  streaming: boolean;
  label: string;
  doneLabel: string;
  meta?: string;
  id: number;
  children?: ComponentChildren;
}) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? false;
  const setOpen = (isOpen: boolean) => setChosen(isOpen);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!streaming || !open) {
      return;
    }

    const timer = setInterval(() => body.current && (body.current.scrollTop = body.current.scrollHeight), 120); // follow the newest words as they are revealed

    return () => clearInterval(timer);
  }, [streaming, open]);

  return (
    <div class={useEnter(id)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        class="activity-row group flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-1 text-left text-muted-foreground transition-colors hover:text-foreground"
      >
        <span class="activity-icon shrink-0 opacity-70">
          <ChevronRight size={14} class={cn('transition-transform duration-200', open && 'rotate-90')} />
        </span>
        {streaming ? <span class="shimmer truncate font-medium">{label}</span> : <span class="truncate">{doneLabel}</span>}
        {meta && <span class="shrink-0 text-xs tabular-nums text-muted-foreground/70">{meta}</span>}
      </button>
      <Collapse open={open}>
        <div ref={body} class="mt-1.5 max-h-56 select-text overflow-y-auto whitespace-pre-wrap border-l-2 pl-3 text-xs leading-relaxed text-muted-foreground">
          <FadeText text={text} streaming={streaming} />
          {streaming && <Caret />}
        </div>
        {children}
      </Collapse>
    </div>
  );
}
