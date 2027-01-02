import { Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useRef } from 'react';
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
  meta?: ReactNode;
  id: number;
  /** Stays the same for this text, so that it is still open when its row is drawn again. */
  openKey: string;
  children?: ReactNode;
}) {
  const [open, toggleOpen] = useRememberedOpen(openKey);
  const body = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // Follow the newest words as they are revealed: whenever the text grows a line, in the same frame, and not otherwise.
  useEffect(() => {
    const scroller = body.current;
    const inner = content.current;
    if (!streaming || !open || !scroller || !inner) {
      return;
    }

    const follow = () => (scroller.scrollTop = scroller.scrollHeight);
    const resizes = new ResizeObserver(follow);
    resizes.observe(inner);
    follow();

    return () => resizes.disconnect();
  }, [streaming, open]);

  return (
    <div className={useEnter(id)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={toggleOpen}
        className="activity-row group flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-1 text-left text-muted-foreground transition-colors hover:text-foreground"
      >
        <span className="activity-icon shrink-0 opacity-70">
          <Sparkles size={14} />
        </span>
        <span className="min-w-0 flex-1 truncate">{streaming ? label : doneLabel}</span>
        {meta}
        {streaming && <StepSpinner />}
        <RowArrow open={open} />
      </button>
      <Collapse open={open} shouldUnmountClosed>
        <div
          ref={body}
          className="mt-1.5 max-h-56 select-text overflow-y-auto whitespace-pre-wrap border-l-2 pl-3 text-xs leading-relaxed text-muted-foreground"
        >
          <div ref={content}>
            <FadeText text={text} streaming={streaming} />
            {streaming && <Caret />}
          </div>
        </div>
        {children}
      </Collapse>
    </div>
  );
}
