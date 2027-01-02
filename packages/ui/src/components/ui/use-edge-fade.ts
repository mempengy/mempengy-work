import type { RefObject } from 'react';
import { useCallback, useLayoutEffect, useState } from 'react';

/** Which sides of a scroller have more to scroll to, so that only those are faded. */
export function useEdgeFade<Scroller extends HTMLElement>(scroller: RefObject<Scroller | null>, axis: 'x' | 'y' = 'x') {
  const [hasMoreBefore, setHasMoreBefore] = useState(false);
  const [hasMoreAfter, setHasMoreAfter] = useState(false);

  const measure = useCallback(() => {
    const element = scroller.current;
    if (!element) {
      return;
    }

    const offset = axis === 'y' ? element.scrollTop : element.scrollLeft;
    const content = axis === 'y' ? element.scrollHeight : element.scrollWidth;
    const viewport = axis === 'y' ? element.clientHeight : element.clientWidth;

    setHasMoreBefore(offset > 1);
    // A pixel of slack, as scroll positions can be fractions.
    setHasMoreAfter(content - viewport - offset > 1);
  }, [scroller, axis]);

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
