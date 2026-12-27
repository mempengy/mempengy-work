import type { RefObject } from 'preact';
import { useCallback, useLayoutEffect, useState } from 'preact/hooks';

/** Which sides of a sideways scroller have more to scroll to, so that only those are faded. */
export function useEdgeFade<Scroller extends HTMLElement>(scroller: RefObject<Scroller | null>) {
  const [hasMoreBefore, setHasMoreBefore] = useState(false);
  const [hasMoreAfter, setHasMoreAfter] = useState(false);

  const measure = useCallback(() => {
    const element = scroller.current;
    if (!element) {
      return;
    }

    setHasMoreBefore(element.scrollLeft > 1);
    // A pixel of slack, as scroll positions can be fractions.
    setHasMoreAfter(element.scrollWidth - element.clientWidth - element.scrollLeft > 1);
  }, [scroller]);

  // After every render, since opening, closing or renaming a tab changes how much there is to scroll.
  useLayoutEffect(measure);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) {
      return;
    }

    const resized = new ResizeObserver(measure);
    resized.observe(element);

    return () => resized.disconnect();
  }, [scroller, measure]);

  return { hasMoreBefore, hasMoreAfter, measure };
}
