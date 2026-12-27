import { useLayoutEffect, useRef } from 'preact/hooks';
import { cn } from '@/lib/utils';

/** Slides the peek along when the label before it changes width, so it does not jump. */
function useSlidingPeek(before: string | undefined, peek: string | undefined) {
  const peekRef = useRef<HTMLSpanElement>(null);
  const previousLeft = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = peekRef.current;
    if (!el) {
      previousLeft.current = null;

      return;
    }

    const nextLeft = el.getBoundingClientRect().left;
    const previous = previousLeft.current;
    previousLeft.current = nextLeft;
    if (previous === null) {
      return;
    }

    const dx = previous - nextLeft;
    if (Math.abs(dx) < 1) {
      return;
    }

    el.style.transition = 'none';
    el.style.transform = `translateX(${dx}px)`;
    void el.offsetWidth;
    el.style.transition = 'transform 240ms var(--ease)';
    el.style.transform = '';
  }, [before, peek]);

  return peekRef;
}

/** The words of an activity line. At work: a steady `label`, then the step under way (`peek`). Done: the `summary`. */
export function GroupLine({ label, peek, summary, summaryEnter }: { label?: string; peek?: string; summary?: string; summaryEnter?: string }) {
  const peekRef = useSlidingPeek(label, peek);

  return (
    <span class="flex min-w-0 flex-1 items-baseline gap-2.5 overflow-hidden">
      {label ? (
        <>
          <span key={label} class="ticker-in shimmer shrink-0 truncate font-medium">
            {label}
          </span>
          {peek && (
            <span ref={peekRef} class="min-w-0 flex-1 overflow-hidden">
              <span key={peek} class="ticker-in block truncate text-foreground/80">
                {peek}
              </span>
            </span>
          )}
        </>
      ) : (
        <span key={summary} class={cn(summaryEnter, 'truncate')}>
          {summary}
        </span>
      )}
    </span>
  );
}
