/**
 * What the user sees while a chat controls the computer: a pill at the top of the screen with a Stop button, and the agent's own
 * cursor moving to each target. Both are windows of ours, which the agent is refused and window screenshots leave out. The cursor
 * is for show only: it lets every click through, and never takes focus.
 */
import { theme } from '../../themes/active';
import { BrowserWindow, screen, type Rectangle } from 'electron';
import { AGENT_CURSOR_COLOR } from '../agent-cursor';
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
}

export const STOP_KEYS = '⌃⌥⌘⎋';

const MASK_POLL_MS = 150;

/** How long the cursor takes to get to a new point. */
const MOVE_MS = 200;

const overlays = new WeakSet<BrowserWindow>();

/** Whether a window is one of these, not the app's own. */
export const isOverlay = (window: BrowserWindow) => overlays.has(window);

const CURSOR = `<body style="margin:0;overflow:hidden"><canvas id=cv style="position:fixed;inset:0;width:100%;height:100%;pointer-events:none"></canvas><script>
const cv = document.getElementById('cv')
const ctx = cv.getContext('2d')
const COLOR = ${JSON.stringify(AGENT_CURSOR_COLOR)}
let W = 0, H = 0, visible = true, holes = []
let shown = false, label = '', x = 0, y = 0, sx = 0, sy = 0, tx = 0, ty = 0
let moveStart = 0, moveDur = ${MOVE_MS}, ringStart = 0, ringDur = 500, raf = 0

function resize(w, h) {
  const dpr = window.devicePixelRatio || 1
  if (W === w && H === h && cv.width === Math.round(w * dpr) && cv.height === Math.round(h * dpr)) return
  W = w; H = h
  cv.width = Math.round(w * dpr)
  cv.height = Math.round(h * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
}

function easeOut(t) { return 1 - Math.pow(1 - t, 3) }

function draw(now) {
  raf = 0
  ctx.clearRect(0, 0, W, H)
  if (!shown || !visible) return
  let more = false
  if (moveStart) {
    const p = Math.min(1, (now - moveStart) / moveDur)
    const e = easeOut(p)
    x = sx + (tx - sx) * e
    y = sy + (ty - sy) * e
    if (p < 1) more = true
    else moveStart = 0
  }
  ctx.save()
  ctx.globalCompositeOperation = 'source-over'
  if (ringStart && now >= ringStart) {
    const rp = (now - ringStart) / ringDur
    if (rp < 1) {
      const e = easeOut(rp)
      const r = 14 * (0.4 + 1.4 * e)
      ctx.save()
      ctx.globalAlpha = 0.9 * (1 - e)
      ctx.strokeStyle = COLOR
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
      more = true
    } else {
      ringStart = 0
    }
  } else if (ringStart) {
    more = true
  }
  // Arrow pointer
  ctx.save()
  ctx.translate(x, y)
  ctx.shadowColor = '${theme.colors.cursor.shadow}'
  ctx.shadowBlur = 2
  ctx.shadowOffsetY = 1
  ctx.beginPath()
  ctx.moveTo(3, 2); ctx.lineTo(10.5, 21); ctx.lineTo(13.1, 13.1); ctx.lineTo(21, 10.5); ctx.closePath()
  ctx.fillStyle = COLOR
  ctx.fill()
  ctx.lineWidth = 1.5
  ctx.lineJoin = 'round'
  ctx.strokeStyle = '${theme.colors.cursor.onLabel}'
  ctx.stroke()
  ctx.restore()
  // Label pill
  if (label) {
    ctx.save()
    ctx.font = '600 13px -apple-system,system-ui,sans-serif'
    let txt = label
    const maxW = 222
    if (ctx.measureText(txt).width > maxW) {
      while (txt.length > 1 && ctx.measureText(txt + '…').width > maxW) txt = txt.slice(0, -1)
      txt += '…'
    }
    const tw = ctx.measureText(txt).width
    const px = x + 18, py = y + 24, pw = tw + 18, ph = 26
    ctx.shadowColor = '${theme.colors.cursor.labelShadow}'
    ctx.shadowBlur = 8
    ctx.shadowOffsetY = 2
    ctx.fillStyle = '${theme.colors.cursor.label}'
    ctx.beginPath()
    ctx.roundRect(px, py, pw, ph, 8)
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.fillStyle = '${theme.colors.cursor.onLabel}'
    ctx.textBaseline = 'middle'
    ctx.fillText(txt, px + 9, py + ph / 2)
    ctx.restore()
  }
  // Punch out foreground window occluders directly from the canvas alpha buffer.
  if (holes.length) {
    ctx.globalCompositeOperation = 'destination-out'
    ctx.fillStyle = '#000'
    for (const r of holes) {
      const rad = Math.min(10, Math.floor(Math.min(r.w, r.h) / 2))
      ctx.beginPath()
      ctx.roundRect(r.x, r.y, r.w, r.h, rad)
      ctx.fill()
    }
  }
  ctx.restore()
  if (more) raf = requestAnimationFrame(draw)
}

function schedule() { if (!raf) raf = requestAnimationFrame(draw) }

window.__setMask = (w, h, vis, rects) => {
  resize(w, h)
  visible = vis
  holes = rects
  schedule()
}

window.__hideCursor = () => {
  shown = false
  moveStart = 0
  ringStart = 0
  schedule()
}

window.__labelCursor = (text) => {
  label = text
  schedule()
}

window.__moveCursor = (w, h, nx, ny, text, isClick, isWaited) => {
  resize(w, h)
  label = text
  if (!shown) { sx = x = nx; sy = y = ny } else { sx = x; sy = y }
  tx = nx; ty = ny
  shown = true
  const now = performance.now()
  moveStart = now
  ringStart = isClick ? now + moveDur : 0
  schedule()
  return isWaited ? new Promise((done) => setTimeout(done, moveDur)) : undefined
}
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

  constructor(
    private onStop: () => void,
    private name: () => string,
    private listWindows?: () => Promise<WindowInfo[]>
  ) {}

  async show({ text, point, windowId, occluders: rects, isClick }: Step): Promise<void> {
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

    // Only the first press waits for the cursor to arrive, so the user sees where the work is; after that it follows along.
    const isWaited = !!isClick && !this.hasWaited;
    this.hasWaited ||= isWaited;
    await cursor.webContents.executeJavaScript(
      `window.__moveCursor(${at.width}, ${at.height}, ${Math.round(point.x - at.x)}, ${Math.round(point.y - at.y)}, ${JSON.stringify(text)}, ${!!isClick}, ${isWaited})`
    );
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
