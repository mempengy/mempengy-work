import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { cn } from '@mempengy/feature-api/renderer';
import type { Point } from '@mempengy/shared/features/office/common/slide-pin';

/** How far the pointer moves before a press on a puck is a drag rather than a click. */
const DRAG_PIXELS = 4;

interface PuckProps {
  label: string;
  name: string;
  at: Point;
  isSelected?: boolean;
  onPick?: () => void;
  /** Given when the puck can be dragged, with where on the slide it was let go. */
  onMove?: (at: Point) => Promise<void>;
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** A drop whose square corner is the spot. It sits in a layer the size of the slide. */
export function PinPuck({ label, name, at, isSelected, onPick, onMove }: PuckProps) {
  const [dragged, setDragged] = useState<Point | null>(null);
  const press = useRef<{ x: number; y: number; slide: DOMRect } | null>(null);
  const shown = dragged ?? at;
  const spotOf = (e: ReactPointerEvent, slide: DOMRect) => ({
    x: clamp((e.clientX - slide.left) / slide.width),
    y: clamp((e.clientY - slide.top) / slide.height)
  });

  return (
    <button
      type="button"
      data-pin-puck
      aria-label={name}
      title={name}
      className={cn(
        'pointer-events-auto absolute flex size-7 -translate-y-full cursor-pointer touch-none items-center justify-center rounded-full rounded-bl-[2px] border-2 border-card bg-primary text-xs font-semibold text-primary-foreground shadow-popover',
        isSelected && 'ring-2 ring-primary/60'
      )}
      style={{ left: `${shown.x * 100}%`, top: `${shown.y * 100}%` }}
      onPointerDown={(e) => {
        const slide = e.currentTarget.parentElement!.getBoundingClientRect();
        press.current = { x: e.clientX, y: e.clientY, slide };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const start = press.current;
        if (start && onMove && (dragged || Math.hypot(e.clientX - start.x, e.clientY - start.y) > DRAG_PIXELS)) {
          setDragged(spotOf(e, start.slide));
        }
      }}
      onPointerUp={(e) => {
        const start = press.current;
        press.current = null;
        if (start && dragged) {
          // It stays where it was let go until the new spot is stored.
          void onMove?.(spotOf(e, start.slide)).finally(() => setDragged(null));
        } else if (start) {
          onPick?.();
        }
      }}
      onPointerCancel={() => {
        press.current = null;
        setDragged(null);
      }}
    >
      {label}
    </button>
  );
}
