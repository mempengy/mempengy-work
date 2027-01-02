import { useRef, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import { cn } from '@/lib/utils';
import { useAnimatedPresence } from '../ui/motion';
import { useBarPlacement } from './use-bar-placement';
import type { Picked } from './use-selection-tracking';

/** How much room there is under and over the card, for the menus that hang off it. */
export interface Room {
  below: number;
  above: number;
}

export interface Place {
  passage: Picked;
  side: string;
  room: Room;
}

type Props = {
  /** The passage the card is about; null closes it. */
  passage: Picked | null;
  wrap: RefObject<HTMLElement | null>;
  card: RefObject<HTMLDivElement | null>;
  /** Stays on screen when its passage is scrolled out of sight. */
  isPinned: boolean;
  className: string;
  onMouseDown?: (e: ReactMouseEvent) => void;
  children: (place: Place) => ReactNode;
};

/** A card beside a passage of the document. It leaves as it was: what it showed last stays on it while it fades. */
export function FloatingCard({ passage, wrap, card, isPinned, className, onMouseDown, children }: Props) {
  const presence = useAnimatedPresence(!!passage);
  const last = useRef(passage);
  if (passage) {
    last.current = passage;
  }

  const shown = last.current;
  const placement = useBarPlacement({ card, wrap, range: shown?.range, isMounted: presence.mounted, isPinned });
  if (!placement || !shown) {
    return null;
  }

  const { left, top, side, room, isGone } = placement;

  return (
    <div className={cn('pointer-events-none absolute inset-x-0 top-0 z-30', isGone && 'invisible')} style={{ transform: `translateY(${top}px)` }}>
      <div className="absolute" style={{ left, transform: 'translateX(-50%)' }}>
        <div
          ref={card}
          data-state={presence.state}
          data-side={side}
          onAnimationEnd={presence.onAnimationEnd}
          className={cn('popover-motion pointer-events-auto rounded-lg border bg-popover shadow-popover', className)}
          onMouseDown={onMouseDown}
        >
          {children({ passage: shown, side, room })}
        </div>
      </div>
    </div>
  );
}
