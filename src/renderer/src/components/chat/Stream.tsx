import { Sparkles } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { FadeText } from '../Markdown';
import { Caret, Collapse } from '../ui/motion';
import { RowArrow } from './RowArrow';
import { StepSpinner } from './StepSpinner';
import { useEnter } from './enter';
import { useRememberedOpen } from './open-rows';

/** Streaming text, folded away unless the user opens it. The words fade in as they arrive. */
export function Stream({
  text,
  streaming,
  label,
  doneLabel,
  meta,
  id,
  openKey,
  children
}: {
  text: string;
  streaming: boolean;
  label: string;
  doneLabel: string;
  /** Shown at the end of the line, such as how long it has run. */
  meta?: ComponentChildren;
  id: number;
  /** Stays the same for this text, so that it is still open when its row is drawn again. */
  openKey: string;
  children?: ComponentChildren;
}) {
  const [open, toggleOpen] = useRememberedOpen(openKey);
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
        onClick={toggleOpen}
        class="activity-row group flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-1 text-left text-muted-foreground transition-colors hover:text-foreground"
      >
        <span class="activity-icon shrink-0 opacity-70">
          <Sparkles size={14} />
        </span>
        <span class="min-w-0 flex-1 truncate">{streaming ? label : doneLabel}</span>
        {meta}
        {streaming && <StepSpinner />}
        <RowArrow open={open} />
      </button>
      <Collapse open={open} shouldUnmountClosed>
        <div ref={body} class="mt-1.5 max-h-56 select-text overflow-y-auto whitespace-pre-wrap border-l-2 pl-3 text-xs leading-relaxed text-muted-foreground">
          <FadeText text={text} streaming={streaming} />
          {streaming && <Caret />}
        </div>
        {children}
      </Collapse>
    </div>
  );
}
