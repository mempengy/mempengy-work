import { roundedBounds, sameBounds, type Bounds } from '../../../src/renderer/src/lib/format';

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

type Size = { width: number; height: number };

interface Freeze {
  io: FreezeIO;
  phase: 'live' | 'freezing' | 'frozen' | 'settling';
  /** Bumped to abandon the async step in flight. */
  run: number;
  /** Undefined until the first report, so a hidden slot still says so once. */
  sent: Bounds | null | undefined;
  early: Promise<string | null> | null;
  still: Still | null;
  pressed: Size;
  target: Bounds | null;
}

function place(freeze: Freeze, bounds: Bounds | null) {
  if (freeze.sent !== undefined && sameBounds(bounds, freeze.sent)) {
    return;
  }

  freeze.sent = bounds;
  void freeze.io.bounds(bounds);
}

function show(freeze: Freeze, next: Still | null) {
  freeze.still = next;
  freeze.io.show(next);
}

const capture = (freeze: Freeze, size?: Size) => freeze.io.capture(size).catch(() => null);

function goLive(freeze: Freeze) {
  freeze.run++;
  freeze.phase = 'live';
  if (freeze.still) {
    show(freeze, null);
  }
}

/** Waits, and says whether the step that asked is still the current one. */
async function isStillCurrent(freeze: Freeze, mine: number, ms: number) {
  await freeze.io.wait(ms);

  return mine === freeze.run;
}

async function startFreeze(freeze: Freeze, size: Size) {
  const mine = ++freeze.run;
  freeze.phase = 'freezing';
  freeze.pressed = size;
  const src = await (freeze.early ?? capture(freeze));
  freeze.early = null;
  if (mine !== freeze.run) {
    return;
  }

  if (src) {
    show(freeze, { src, ...size, blurred: false });
    if (!(await isStillCurrent(freeze, mine, PAINT_MS))) {
      return;
    }
  }

  freeze.phase = 'frozen';
  place(freeze, null);
}

/** Swaps the picture for one laid out at the new size and unblurs it. False when the drag moved on meanwhile. */
async function repaint(freeze: Freeze, mine: number, size: Size) {
  freeze.sent = undefined; // capturing at a size moves the view, so the next placement must be sent
  const src = await capture(freeze, size);
  if (mine !== freeze.run) {
    return false;
  }

  if (!src) {
    return true;
  }

  show(freeze, { src, ...size, blurred: freeze.still!.blurred });
  if (!(await isStillCurrent(freeze, mine, PAINT_MS))) {
    return false;
  }

  show(freeze, { src, ...size, blurred: false });

  return isStillCurrent(freeze, mine, UNBLUR_MS);
}

/** The drag ended: bring the view back without a visible jump. */
async function settle(freeze: Freeze) {
  const mine = ++freeze.run;
  freeze.phase = 'settling';
  const size = { width: freeze.target!.width, height: freeze.target!.height };
  const isResized = size.width !== freeze.pressed.width || size.height !== freeze.pressed.height;
  if (freeze.still && isResized && !(await repaint(freeze, mine, size))) {
    return;
  }

  place(freeze, freeze.target);
  if (await isStillCurrent(freeze, mine, PAINT_MS)) {
    goLive(freeze);
  }
}

function tickLive(freeze: Freeze, size: Size, { dragging, intent }: FreezeInput) {
  if (dragging) {
    void startFreeze(freeze, size);

    return;
  }

  if (!intent) {
    freeze.early = null;
  } else {
    freeze.early ??= capture(freeze);
  }

  place(freeze, freeze.target);
}

/** A drag while the view is out of the way. */
function tickDragged(freeze: Freeze, size: Size) {
  if (freeze.phase === 'settling') {
    freeze.run++; // grabbed again before the view came back: stay on the picture
    freeze.phase = 'frozen';
    place(freeze, null);
  }

  const { still, pressed } = freeze;
  if (still && !still.blurred && (size.width !== pressed.width || size.height !== pressed.height)) {
    show(freeze, { ...still, blurred: true });
  }
}

function tick(freeze: Freeze, input: FreezeInput) {
  const { rect, visible, dragging } = input;
  freeze.target = visible && rect.width > 0 ? roundedBounds(rect) : null;
  if (!freeze.target) {
    freeze.early = null;
    goLive(freeze);
    place(freeze, null);

    return;
  }

  const size = { width: freeze.target.width, height: freeze.target.height };
  if (freeze.phase === 'live') {
    tickLive(freeze, size, input);
  } else if (freeze.phase === 'freezing') {
    // The view follows the slot until the picture is ready. A drag already over needs no picture.
    place(freeze, freeze.target);
    if (!dragging) {
      goLive(freeze);
    }
  } else if (dragging) {
    tickDragged(freeze, size);
  } else if (freeze.phase === 'frozen') {
    void settle(freeze);
  }
}

/**
 * Keeps the native view on its slot, swapping in a picture of the page while a divider is dragged.
 * The native view paints above HTML, so every effect happens on the picture while the view is out of the way.
 * Call `tick` once per frame.
 */
export function createResizeFreeze(io: FreezeIO) {
  const freeze: Freeze = { io, phase: 'live', run: 0, sent: undefined, early: null, still: null, pressed: { width: 0, height: 0 }, target: null };

  return {
    tick: (input: FreezeInput) => tick(freeze, input),
    dispose() {
      freeze.early = null;
      goLive(freeze);
      place(freeze, null);
    }
  };
}
