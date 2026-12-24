import type { RefObject } from 'preact';
import { useEffect } from 'preact/hooks';
import { restingHeight } from './card-height';

/** How long a card takes to change size, the same as the `duration-200` its neighbours move with. */
const MOVE_MS = 200;

/** Slides the box of a card from one height to the next. Its contents are laid out at once, and the box uncovers them. */
export function useHeightMotion(card: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const element = card.current!;
    const box = element.firstElementChild as HTMLElement;
    let last = restingHeight(element);
    let motion: Animation | undefined;
    // This runs after layout and before paint, so the old height is never seen to jump to the new one.
    const resized = new ResizeObserver(() => {
      const next = restingHeight(element);
      // One picked while it is still moving carries on from where it is.
      const from = motion?.playState === 'running' ? box.offsetHeight : last;
      last = next;
      if (from === next || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return;
      }

      motion?.cancel();
      const easing = getComputedStyle(box).getPropertyValue('--ease').trim();
      motion = box.animate(
        [
          { height: `${from}px`, overflow: 'clip' },
          { height: `${next}px`, overflow: 'clip' }
        ],
        { duration: MOVE_MS, easing }
      );
    });

    resized.observe(element.querySelector('[data-card-body]')!);

    return () => {
      resized.disconnect();
      motion?.cancel();
    };
  }, [card]);
}
