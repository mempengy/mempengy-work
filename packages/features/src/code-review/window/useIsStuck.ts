import type { RefObject } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { diffScrollRoot } from './state';

/**
 * Whether the element a sticky header belongs to has been scrolled up past the top edge, so the header is riding over
 * its content. Watches a thin sentinel at the top of the card: once the sentinel has left above, the header is stuck.
 */
export function useIsStuck(sentinelRef: RefObject<HTMLElement | null>): boolean {
  const [isStuck, setIsStuck] = useState(false);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        setIsStuck(!entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0));
      },
      { root: diffScrollRoot.peek(), threshold: [0, 1] }
    );
    observer.observe(sentinel);

    return () => observer.disconnect();
  }, [sentinelRef]);

  return isStuck;
}
