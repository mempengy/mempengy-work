import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { diffScrollRoot } from './state';

const NEAR_MARGIN = '1800px 0px';

/**
 * Whether the element is within a screen or two of what the reader sees. A card far above or below keeps only its header
 * and an empty box of the height it had, so a review of many files draws the few the reader is at, not all of them.
 * `onLeave` runs just before it reports false, while the element still has its full height.
 */
export function useNearViewport(ref: RefObject<HTMLElement | null>, initial: boolean, onLeave: () => void): boolean {
  const [isNear, setIsNear] = useState(initial);
  const leaveRef = useRef(onLeave);
  leaveRef.current = onLeave;

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry.isIntersecting) {
          leaveRef.current();
        }

        setIsNear(entry.isIntersecting);
      },
      { root: diffScrollRoot.peek(), rootMargin: NEAR_MARGIN }
    );
    observer.observe(element);

    return () => observer.disconnect();
  }, [ref]);

  return isNear;
}
