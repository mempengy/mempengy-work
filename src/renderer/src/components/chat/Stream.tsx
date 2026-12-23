import { Loader2, Sparkles } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { FadeText } from '../Markdown';
import { Caret, Collapse } from '../ui/motion';
import { RowArrow } from './RowArrow';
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
  /** Shown at the end of the line, such as how long it has run. */
  meta?: ComponentChildren;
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
          <Sparkles size={14} />
        </span>
        <span class="min-w-0 flex-1 truncate">{streaming ? label : doneLabel}</span>
        {meta}
        {streaming && <Loader2 size={13} class="shrink-0 animate-spin text-primary" />}
        <RowArrow open={open} />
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
