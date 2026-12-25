import { useEffect, useState } from 'preact/hooks';
import { usePaneDom } from '../../../src/renderer/src/components/pane-view';

/** What is on screen of the deck, read back from the editor, which offers no callbacks for it. */

const SLIDES = "[data-testid='pptx-worker-editor'] button[data-slide-id]";

export const CANVAS = "[data-testid='pptx-slide-canvas']";

/** Keeps `read` up to date, and draws again only when it changes. */
function useWatched<Value>(read: () => Value, wait: (again: () => void) => () => void, isOn: boolean): Value {
  const [value, setValue] = useState(read);
  useEffect(() => {
    if (!isOn) {
      return;
    }

    let stop = () => {};
    let last = '';
    const look = () => {
      const next = read();
      const text = JSON.stringify(next);
      if (text !== last) {
        last = text;
        setValue(() => next);
      }

      stop = wait(look);
    };

    look();

    return () => stop();
    // oxlint-disable-next-line react/exhaustive-deps -- `read` and `wait` are new every render
  }, [isOn]);

  return value;
}

const later = (again: () => void) => {
  const timer = setTimeout(again, 250);

  return () => clearTimeout(timer);
};

const nextFrame = (again: () => void) => {
  const frame = requestAnimationFrame(again);

  return () => cancelAnimationFrame(frame);
};

/** The slide being shown, from 1, and how many there are. 0 until the editor lists them. */
export function useSlidePosition() {
  const paneDom = usePaneDom();

  return useWatched(
    () => {
      const slides = [...paneDom().querySelectorAll<HTMLElement>(SLIDES)];

      return { slide: slides.findIndex((button) => button.getAttribute('aria-current') === 'page') + 1, count: slides.length };
    },
    later,
    true
  );
}

/** Where the slide is drawn within `root`, followed as it is resized and scrolled. */
export function useCanvasBox(root: { current: HTMLElement | null }, isOn: boolean) {
  return useWatched(
    () => {
      // While a newer file loads behind the one on screen, the one on screen comes first.
      const canvas = root.current?.querySelector(CANVAS)?.getBoundingClientRect();
      const frame = root.current?.getBoundingClientRect();

      return canvas?.width && frame
        ? { left: canvas.left - frame.left, top: canvas.top - frame.top, width: canvas.width, height: canvas.height, room: frame.width }
        : null;
    },
    nextFrame,
    isOn
  );
}
