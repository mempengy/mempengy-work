import { useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { CommentMarkdown } from './CommentMarkdown';

const OVERFLOW_SLOP_PX = 24;

/** Renders Markdown that smoothly collapses with a soft bottom fade only when its rendered height meaningfully exceeds `collapsedHeight`. */
export function CollapsibleMarkdown({ text, isStreaming = false, collapsedHeight = 160 }: { text: string; isStreaming?: boolean; collapsedHeight?: number }) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [fullHeight, setFullHeight] = useState(0);
  const [isOverflowing, setIsOverflowing] = useState(false);

  useLayoutEffect(() => {
    const element = contentRef.current;
    if (!element) {
      return;
    }

    const measure = () => {
      const scrollHeight = element.scrollHeight;
      setFullHeight(scrollHeight);
      setIsOverflowing(scrollHeight > collapsedHeight + OVERFLOW_SLOP_PX);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);

    return () => observer.disconnect();
  }, [text, collapsedHeight]);

  const shouldClamp = !isStreaming && isOverflowing && !isExpanded;

  return (
    <div>
      <div
        ref={contentRef}
        className={cn(
          'relative overflow-hidden transition-[max-height] duration-250 ease-[var(--ease)]',
          shouldClamp && '[mask-image:linear-gradient(to_bottom,black_62%,transparent)]'
        )}
        style={{ maxHeight: shouldClamp ? `${collapsedHeight}px` : fullHeight ? `${fullHeight}px` : undefined }}
      >
        <CommentMarkdown text={text} isStreaming={isStreaming} />
      </div>
      {!isStreaming && isOverflowing && (
        <button
          type="button"
          onClick={() => setIsExpanded((previous) => !previous)}
          className="mt-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          {isExpanded ? copy.diff.showLess : copy.diff.showMore}
        </button>
      )}
    </div>
  );
}
