/**
 * Where the agent's cursor is while it works in a window. The cursor belongs to a point in that window, so its place on screen is
 * always worked out from where the window is now. No Electron here, so it can be tested.
 */
import { errorMessage } from '@mempengy/shared/feature-api/shared';
import { CURSOR_DRAG_MS, CURSOR_MOVE_MS } from '@mempengy/feature-api/main';
import type { WindowInfo } from './driver';

export interface Point {
  x: number;
  y: number;
}

/** What draws the cursor: a small window of ours. */
export interface CursorSurface {
  /** Puts the arrow's tip at a point on screen. */
  place(tip: Point): void;
  /** Shows the cursor directly above this window, so whatever covers the window covers the cursor too. Throws when it is gone. */
  stackAbove(windowId: number): void;
  setLabel(text: string): void;
  /** Draws a ring where the cursor is. */
  press(): void;
  hide(): void;
  close(): void;
}

/** What the cursor should show, in the window it works in. */
export interface CursorAim {
  windowId: number;
  /** From the window's top-left corner, in points. */
  offset: Point;
  text: string;
  isClick?: boolean;
  /** Where a drag lets go, from the window's corner as it was when the drag began. */
  dragTo?: Point;
  /** The window as the caller has just seen it. With it the cursor does not look the window up again: the follow-up look corrects any drift. */
  seen?: Pick<WindowInfo, 'x' | 'y' | 'onScreen'>;
}

interface Glide {
  from: Point;
  startedAt: number;
  durationMs: number;
}

const FOLLOW_MS = 150;
const FRAME_MS = 16;

const add = (point: Point, offset: Point): Point => ({ x: point.x + offset.x, y: point.y + offset.y });
const wait = (durationMs: number) => new Promise((done) => setTimeout(done, durationMs));

/**
 * Where a cursor window of this size goes for its tip to be at `tip`, and where the tip then is inside it. The window stays within
 * the display the tip is on: macOS shows a window on only one display, the one that holds most of it.
 */
export function frameFor(
  tip: Point,
  display: Point & { width: number; height: number },
  { width, height, margin }: { width: number; height: number; margin: number }
): { corner: Point; tip: Point } {
  const within = (value: number, start: number, end: number) => Math.round(Math.max(start, Math.min(value, end)));
  const corner = {
    x: within(tip.x - margin, display.x, display.x + display.width - width),
    y: within(tip.y - margin, display.y, display.y + display.height - height)
  };

  return { corner, tip: { x: Math.round(tip.x) - corner.x, y: Math.round(tip.y) - corner.y } };
}

export class WindowCursor {
  private aim: Pick<CursorAim, 'windowId' | 'offset'> | null = null;
  /** The target window's corner when last looked at. */
  private corner: Point = { x: 0, y: 0 };
  /** Where the tip is on screen. Null while the cursor is hidden. */
  private tip: Point | null = null;
  /** Set by a drag, which may move the window: the cursor then keeps to the screen until the next step. */
  private pinned: Point | null = null;
  private glide: Glide | null = null;
  private isPressPending = false;
  /** Whether this hold of the computer has already waited once for the cursor to arrive. */
  private hasWaited = false;
  private isClosed = false;
  private followTimer: ReturnType<typeof setTimeout> | undefined;
  private frameTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private surface: CursorSurface,
    private listWindows: () => Promise<WindowInfo[]>
  ) {}

  /** Moves to a point in a window. A drag presses there and then glides to where it lets go. */
  async show({ windowId, offset, text, isClick, dragTo, seen }: CursorAim): Promise<void> {
    if (this.isClosed) {
      return;
    }

    const aim = { windowId, offset };
    this.aim = aim;
    this.pinned = null;
    this.glide = null;
    this.isPressPending = false;
    const from = this.tip;
    // Nothing draws until the window is found, or the cursor would jump to its new place and glide there afterwards.
    clearTimeout(this.frameTimer);
    this.scheduleFollow();
    this.surface.setLabel(text);
    if (seen?.onScreen) {
      this.corner = { x: seen.x, y: seen.y };
    } else if (!(await this.locate()) || this.aim !== aim) {
      return;
    }

    this.isPressPending = !!isClick;
    this.startGlide(from ?? this.goal(), CURSOR_MOVE_MS);
    this.stack();

    // Only the first press waits for the cursor to arrive, so the user sees where the work is; after that it follows along. A drag
    // always waits, so its press is seen before the cursor moves on.
    const isFirstPress = !!isClick && !this.hasWaited;
    this.hasWaited ||= isFirstPress;
    if (!isFirstPress && !dragTo) {
      return;
    }

    await wait(CURSOR_MOVE_MS);
    if (dragTo && this.aim === aim && this.tip) {
      this.pinned = add(this.corner, dragTo);
      this.firePress();
      this.startGlide(this.tip, CURSOR_DRAG_MS);
    }
  }

  setLabel(text: string): void {
    this.surface.setLabel(text);
  }

  close(): void {
    this.isClosed = true;
    this.aim = null;
    this.hide();
    clearTimeout(this.followTimer);
    this.surface.close();
  }

  private goal(): Point {
    return this.pinned ?? add(this.corner, this.aim?.offset ?? { x: 0, y: 0 });
  }

  private hide(): void {
    clearTimeout(this.frameTimer);
    this.tip = null;
    this.glide = null;
    this.isPressPending = false;
    this.surface.hide();
  }

  /** Looks up where the target window is now. One that is closed, minimized or on another Space has no place for the cursor. */
  private async locate(): Promise<boolean> {
    const aim = this.aim;
    const windows = await this.listWindows();
    if (!aim || this.aim !== aim) {
      return false;
    }

    const target = windows.find((window) => window.windowId === aim.windowId);
    if (!target?.onScreen) {
      this.hide();
      // Looked for again, since the window may come back.
      this.scheduleFollow();

      return false;
    }

    this.corner = { x: target.x, y: target.y };

    return true;
  }

  /** Done again on every look: raising the target puts it in front of the cursor, and nothing tells us when that happens. */
  private stack(): void {
    if (!this.aim) {
      return;
    }

    try {
      this.surface.stackAbove(this.aim.windowId);
    } catch {
      // The window closed since it was listed.
      this.hide();
    }
  }

  private scheduleFollow(): void {
    clearTimeout(this.followTimer);
    if (this.isClosed) {
      return;
    }

    this.followTimer = setTimeout(() => void this.follow(), FOLLOW_MS);
    this.followTimer.unref?.();
  }

  private async follow(): Promise<void> {
    try {
      if (await this.locate()) {
        this.draw();
        this.stack();
      }
    } catch (e) {
      console.warn('[computer] Could not follow the window:', errorMessage(e));
    }

    this.scheduleFollow();
  }

  private startGlide(from: Point, durationMs: number): void {
    this.glide = { from, startedAt: performance.now(), durationMs };
    this.draw();
  }

  /** Puts the cursor where it is by now, and carries on until it arrives. The goal moves with the window even on the way. */
  private draw(): void {
    clearTimeout(this.frameTimer);
    const goal = this.goal();
    const progress = this.glide ? Math.min(1, (performance.now() - this.glide.startedAt) / this.glide.durationMs) : 1;
    const eased = 1 - Math.pow(1 - progress, 3);
    const from = this.glide?.from ?? goal;
    this.tip = { x: from.x + (goal.x - from.x) * eased, y: from.y + (goal.y - from.y) * eased };
    this.surface.place(this.tip);
    if (progress < 1) {
      this.frameTimer = setTimeout(() => this.draw(), FRAME_MS);

      return;
    }

    this.glide = null;
    this.firePress();
  }

  private firePress(): void {
    if (this.isPressPending) {
      this.isPressPending = false;
      this.surface.press();
    }
  }
}
