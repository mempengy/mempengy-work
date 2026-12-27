import type { RefObject } from 'preact';
import { useCallback, useLayoutEffect, useState } from 'preact/hooks';

/** The space between the button and the strip, as in the header's `gap-1`. */
const BUTTON_GAP = 4;

/** Whether some tab of the strip is out of sight, or would be without the button that this puts beside the strip. */
export function useTabOverflow(strip: RefObject<HTMLDivElement | null>, button: RefObject<HTMLDivElement | null>) {
  const [isOverflowing, setIsOverflowing] = useState(false);

  const measure = useCallback(() => {
    const element = strip.current;
    if (!element) {
      return;
    }

    // Measured from the last tab, since the highlight can widen what there is to scroll while it slides.
    const lastTab = [...element.querySelectorAll<HTMLElement>('[role="tab"]')].at(-1);
    const tabsWidth = lastTab ? lastTab.offsetLeft + lastTab.offsetWidth : 0;
    // The room the strip would have without the button: counting it keeps the button from holding itself in place.
    const buttonWidth = button.current ? button.current.offsetWidth + BUTTON_GAP : 0;
    setIsOverflowing(tabsWidth - (element.clientWidth + buttonWidth) > 1);
  }, [strip, button]);

  // After every render, since opening, closing or renaming a tab changes how much room the tabs take.
  useLayoutEffect(measure);

  useLayoutEffect(() => {
    const element = strip.current;
    if (!element) {
      return;
    }

    const resized = new ResizeObserver(measure);
    resized.observe(element);

    return () => resized.disconnect();
  }, [strip, measure]);

  return isOverflowing;
}
