import { roundedBounds, sameBounds, type Bounds } from '@/lib/format';

/** The picture standing in for the native view. `blurred` hides that it is stale. */
export interface Still {
  src: string;
  width: number;
  height: number;
  blurred: boolean;
}

export interface FreezeIO {
  /** A decoded picture of the page, or null if it could not be taken. With `size`, the page is laid out at that size first. */
  capture: (size?: { width: number; height: number }) => Promise<string | null>;
  /** Place the native view, or hide it. */
  bounds: (bounds: Bounds | null) => unknown;
  show: (still: Still | null) => void;
  wait: (ms: number) => Promise<unknown>;
}

export interface FreezeInput {
  rect: DOMRect;
  visible: boolean;
  dragging: boolean;
  intent: boolean;
}

/** Long enough for the renderer to have painted a picture, or the native view to have covered it. */
export const PAINT_MS = 50;
/** Matches the blur's fade-out. */
export const UNBLUR_MS = 160;

/**
 * Keeps the native view on its slot, swapping in a picture of the page while a divider is dragged.
 * The native view paints above HTML, so every effect happens on the picture while the view is out of the way.
 * Call `tick` once per frame.
 */
export function createResizeFreeze(io: FreezeIO) {
  let phase: 'live' | 'freezing' | 'frozen' | 'settling' = 'live';
  let run = 0; // bumped to abandon the async step in flight
  let sent: Bounds | null | undefined; // undefined until the first report, so a hidden slot still says so once
  let early: Promise<string | null> | null = null;
  let still: Still | null = null;
  let pressed = { width: 0, height: 0 };
  let target: Bounds | null = null;

  const place = (bounds: Bounds | null) => {
    if (sent !== undefined && sameBounds(bounds, sent)) {
      return;
    }

    sent = bounds;
    void io.bounds(bounds);
  };

  const show = (next: Still | null) => {
    still = next;
    io.show(next);
  };

  const capture = (size?: { width: number; height: number }) => io.capture(size).catch(() => null);
  const live = () => {
    run++;
    phase = 'live';
    if (still) {
      show(null);
    }
  };

  async function freeze(size: { width: number; height: number }) {
    const mine = ++run;
    phase = 'freezing';
    pressed = size;
    const src = await (early ?? capture());
    early = null;
    if (mine !== run) {
      return;
    }

    if (src) {
      show({ src, ...size, blurred: false });
      await io.wait(PAINT_MS);
      if (mine !== run) {
        return;
      }
    }

    phase = 'frozen';
    place(null);
  }

  /** The drag ended: bring the view back without a visible jump. */
  async function settle() {
    const mine = ++run;
    phase = 'settling';
    const size = { width: target!.width, height: target!.height };
    if (still && (size.width !== pressed.width || size.height !== pressed.height)) {
      sent = undefined; // capturing at a size moves the view, so the next placement must be sent
      const src = await capture(size);
      if (mine !== run) {
        return;
      }

      if (src) {
        show({ src, ...size, blurred: still!.blurred });
        await io.wait(PAINT_MS);
        if (mine !== run) {
          return;
        }

        show({ src, ...size, blurred: false });
        await io.wait(UNBLUR_MS);
        if (mine !== run) {
          return;
        }
      }
    }

    place(target);
    await io.wait(PAINT_MS);
    if (mine === run) {
      live();
    }
  }

  return {
    tick({ rect, visible, dragging, intent }: FreezeInput) {
      target = visible && rect.width > 0 ? roundedBounds(rect) : null;
      if (!target) {
        early = null;
        live();
        place(null);

        return;
      }

      const size = { width: target.width, height: target.height };
      if (phase === 'live') {
        if (dragging) {
          void freeze(size);
        } else {
          if (!intent) {
            early = null;
          } else {
            early ??= capture();
          }

          place(target);
        }
      } else if (phase === 'freezing') {
        // The view follows the slot until the picture is ready. A drag already over needs no picture.
        place(target);
        if (!dragging) {
          live();
        }
      } else if (dragging) {
        if (phase === 'settling') {
          run++; // grabbed again before the view came back: stay on the picture
          phase = 'frozen';
          place(null);
        }

        if (still && !still.blurred && (size.width !== pressed.width || size.height !== pressed.height)) {
          show({ ...still, blurred: true });
        }
      } else if (phase === 'frozen') {
        void settle();
      }
    },
    dispose() {
      early = null;
      live();
      place(null);
    }
  };
}
