/**
 * What the user sees while a chat controls the computer: a pill at the top of the screen with a Stop button, and the agent's own
 * cursor moving to each target. Both are windows of ours, which the agent is refused and window screenshots leave out. The cursor
 * is for show only: it lets every click through, and never takes focus.
 */
import { theme } from '../../themes/active';
import { BrowserWindow, screen, type Rectangle } from 'electron';
import { STOP_KEYS } from '../../shared/computer';
import { AGENT_CURSOR_COLOR, CURSOR_DRAG_MS, CURSOR_PAINTER } from '../agent-cursor';
import type { WindowInfo } from './driver';
import { occluders, type Rect } from './guard';

export interface Step {
  /** What is being done, for the pill and the cursor's label. */
  text: string;
  /** Where on screen, in points. Left out when there is no one place, or the target window is not on screen. */
  point?: { x: number; y: number };
  /** Target window id, used to keep occlusion in sync as windows are raised or moved. */
  windowId?: number;
  /** Screen-space rects of windows currently in front of the target window. */
  occluders?: Rect[];
  /** The pointer presses there, so a ring is drawn. */
  isClick?: boolean;
  /** Where a drag lets go, in points: the cursor glides there while the window is dragged. */
  dragTo?: { x: number; y: number };
  /** The target window's top-left corner in points, so the cursor moves with the window if the window moves. */
  windowOrigin?: { x: number; y: number };
}

const MASK_POLL_MS = 150;

const overlays = new WeakSet<BrowserWindow>();

/** Whether a window is one of these, not the app's own. */
export const isOverlay = (window: BrowserWindow) => overlays.has(window);

const CURSOR = `<body style="margin:0;overflow:hidden"><canvas id=cv style="position:fixed;inset:0;width:100%;height:100%;pointer-events:none"></canvas><script>
${CURSOR_PAINTER}
const cursor = createCursor(document.getElementById('cv'))
window.__setMask = cursor.mask
window.__hideCursor = cursor.hide
window.__labelCursor = cursor.label
window.__moveCursor = cursor.move
window.__glideCursor = cursor.glide
window.__carryCursor = cursor.carry
</script></body>`;

const PILL = `<body style="margin:0;overflow:hidden;font:500 13px -apple-system,system-ui;display:flex;justify-content:center">
<div style="display:flex;align-items:center;gap:10px;height:36px;margin-top:4px;padding:0 6px 0 14px;background:${theme.colors.cursor.label};color:${theme.colors.cursor.onLabel};border-radius:18px;max-width:100%">
<span style="width:8px;height:8px;border-radius:50%;background:${AGENT_CURSOR_COLOR};flex:none"></span>
<span id=t style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></span>
<a href="https://stop.invalid/" style="flex:none;color:${theme.colors.cursor.label};background:${theme.colors.cursor.onLabel};border-radius:13px;padding:4px 10px;text-decoration:none;cursor:default">Stop ${STOP_KEYS}</a>
</div></body>`;

const page = (html: string) => `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;

function floating(bounds: Rectangle): BrowserWindow {
  const window = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    hasShadow: false,
    focusable: false,
    show: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    enableLargerThanScreen: true,
    webPreferences: { sandbox: true }
  });
  overlays.add(window);
  window.setAlwaysOnTop(true, 'screen-saver');

  return window;
}

export class ComputerOverlay {
  private pill: Promise<BrowserWindow> | null = null;
  private cursor: Promise<BrowserWindow> | null = null;
  private targetWindowId: number | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private lastMaskKey = '';
  /** Whether this hold of the computer has already waited once for the cursor to arrive. */
  private hasWaited = false;
  /** Where the target window was when the cursor last looked. Null while a drag moves the window, which the glide shows instead. */
  private trackedOrigin: { x: number; y: number } | null = null;

  constructor(
    private onStop: () => void,
    private name: () => string,
    private listWindows?: () => Promise<WindowInfo[]>
  ) {}

  async show({ text, point, windowId, occluders: rects, isClick, dragTo, windowOrigin }: Step): Promise<void> {
    const pill = await (this.pill ??= this.openPill());
    if (pill.isDestroyed()) {
      return;
    }

    await pill.webContents.executeJavaScript(`t.textContent = ${JSON.stringify(`${this.name()}: ${text}`)}`);
    if (!point) {
      return this.showWithoutPoint(text, windowId);
    }

    const cursor = await (this.cursor ??= this.openCursor(point));
    if (cursor.isDestroyed()) {
      return;
    }

    const targetBounds = screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).bounds;
    const cur = cursor.getBounds();
    if (cur.x !== targetBounds.x || cur.y !== targetBounds.y || cur.width !== targetBounds.width || cur.height !== targetBounds.height) {
      cursor.setBounds(targetBounds);
    }

    const at = cursor.getBounds();
    await this.applyMask(cursor, at, rects ?? [], true);
    if (windowId !== undefined) {
      this.startTracking(windowId);
    } else {
      this.stopTracking();
    }

    this.trackedOrigin = dragTo ? null : (windowOrigin ?? null);
    await this.moveCursor(cursor, at, { point, text, isClick, dragTo });
  }

  /** Glides the cursor to the point. A drag presses there and then glides to where it lets go. */
  private async moveCursor(cursor: BrowserWindow, at: Rectangle, { point, text, isClick, dragTo }: Step & { point: { x: number; y: number } }) {
    // Only the first press waits for the cursor to arrive, so the user sees where the work is; after that it follows along. A drag
    // always waits, so its press is seen before the cursor moves on.
    const isFirstPress = !!isClick && !this.hasWaited;
    this.hasWaited ||= isFirstPress;
    const isWaited = isFirstPress || !!dragTo;
    await cursor.webContents.executeJavaScript(
      `window.__moveCursor(${at.width}, ${at.height}, ${Math.round(point.x - at.x)}, ${Math.round(point.y - at.y)}, ${JSON.stringify(text)}, ${!!isClick}, ${isWaited})`
    );
    if (dragTo) {
      await cursor.webContents.executeJavaScript(`window.__glideCursor(${Math.round(dragTo.x - at.x)}, ${Math.round(dragTo.y - at.y)}, ${CURSOR_DRAG_MS})`);
    }
  }

  /** The cursor moves with its window when the window moves, so it stays where it was in the window. */
  private async followWindow(cursor: BrowserWindow, target: WindowInfo | undefined): Promise<void> {
    if (!target || !this.trackedOrigin) {
      return;
    }

    const dx = target.x - this.trackedOrigin.x;
    const dy = target.y - this.trackedOrigin.y;
    this.trackedOrigin = { x: target.x, y: target.y };
    if (dx !== 0 || dy !== 0) {
      await cursor.webContents.executeJavaScript(`window.__carryCursor(${dx}, ${dy})`);
    }
  }

  /** A window that is not on screen has no place for the cursor. A step that names no window leaves it where it is. */
  private async showWithoutPoint(text: string, windowId: number | undefined): Promise<void> {
    if (windowId !== undefined) {
      this.stopTracking();
    }

    const cursor = await this.cursor;
    if (cursor && !cursor.isDestroyed()) {
      await cursor.webContents.executeJavaScript(windowId === undefined ? `window.__labelCursor?.(${JSON.stringify(text)})` : `window.__hideCursor?.()`);
    }
  }

  hide(): void {
    this.stopTracking();
    this.hasWaited = false;
    for (const window of [this.pill, this.cursor]) {
      void window?.then((win) => !win.isDestroyed() && win.destroy());
    }

    this.cursor = null;
    this.pill = null;
  }

  private startTracking(windowId: number): void {
    this.targetWindowId = windowId;
    if (!this.listWindows || this.pollTimer) {
      return;
    }

    const tick = async () => {
      this.pollTimer = null;
      const wid = this.targetWindowId;
      if (wid === null || !this.listWindows || !this.cursor) {
        return;
      }

      try {
        const cursor = await this.cursor;
        if (!cursor || cursor.isDestroyed() || this.targetWindowId !== wid) {
          return;
        }

        const windows = await this.listWindows();
        if (cursor.isDestroyed() || this.targetWindowId !== wid) {
          return;
        }

        const target = windows.find((candidate) => candidate.windowId === wid);
        await this.followWindow(cursor, target);
        await this.applyMask(cursor, cursor.getBounds(), target ? occluders(windows, target) : [], !!target?.onScreen);
      } catch {
        // Best-effort live occlusion refresh; ignore transient driver/window errors.
      } finally {
        if (this.targetWindowId !== null && !this.pollTimer) {
          this.pollTimer = setTimeout(() => void tick(), MASK_POLL_MS);
          this.pollTimer.unref?.();
        }
      }
    };

    this.pollTimer = setTimeout(() => void tick(), MASK_POLL_MS);
    this.pollTimer.unref?.();
  }

  private stopTracking(): void {
    this.targetWindowId = null;
    this.trackedOrigin = null;
    this.lastMaskKey = '';
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async applyMask(cursor: BrowserWindow, at: Rectangle, rects: Rect[], visible: boolean): Promise<void> {
    const local = visible
      ? rects
          .map((rect) => ({ x: Math.round(rect.x - at.x), y: Math.round(rect.y - at.y), w: Math.round(rect.width), h: Math.round(rect.height) }))
          .filter((rect) => rect.w > 0 && rect.h > 0 && rect.x + rect.w > 0 && rect.y + rect.h > 0 && rect.x < at.width && rect.y < at.height)
      : [];
    const key = `${visible ? 1 : 0}:${at.width}x${at.height}:${local.map((rect) => `${rect.x},${rect.y},${rect.w},${rect.h}`).join(';')}`;
    if (key === this.lastMaskKey) {
      return;
    }

    this.lastMaskKey = key;
    await cursor.webContents.executeJavaScript(`window.__setMask(${at.width}, ${at.height}, ${visible}, ${JSON.stringify(local)})`);
  }

  private async openPill(): Promise<BrowserWindow> {
    const area = screen.getPrimaryDisplay().workArea;
    const width = Math.min(460, area.width);
    const window = floating({ x: Math.round(area.x + (area.width - width) / 2), y: area.y, width, height: 46 });
    window.webContents.on('will-navigate', (e) => {
      e.preventDefault();
      this.onStop();
    });
    await window.loadURL(page(PILL));
    window.showInactive();

    return window;
  }

  private async openCursor(point: { x: number; y: number }): Promise<BrowserWindow> {
    const window = floating(screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).bounds);
    window.setIgnoreMouseEvents(true);
    await window.loadURL(page(CURSOR));
    window.showInactive();

    return window;
  }
}
