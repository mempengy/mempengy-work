/**
 * The agent's cursor inside a web page. It is drawn on a canvas in an isolated world, which the page's scripts and security
 * rules leave alone, and in the top layer, above the page's dialogs. It stays until the turn ends.
 */
import type { WebContents } from 'electron';
import { CURSOR_PAINTER } from '../../../src/main/agent-cursor';

/** Any id but 0, the page's own world. */
const WORLD = 1207;

export interface CursorStep {
  x: number;
  y: number;
  label: string;
  isClick?: boolean;
}

const DRAW = `(() => {
  ${CURSOR_PAINTER}
  let it = window.__pengyCursor
  if (!it || !it.host.isConnected) {
    const host = document.createElement('div')
    host.popover = 'manual'
    Object.assign(host.style, { position: 'fixed', inset: '0', width: '100%', height: '100%', margin: '0', padding: '0', border: '0', background: 'transparent', overflow: 'hidden', pointerEvents: 'none', zIndex: '2147483647' })
    const canvas = document.createElement('canvas')
    Object.assign(canvas.style, { position: 'fixed', left: '0', top: '0', pointerEvents: 'none' })
    host.attachShadow({ mode: 'closed' }).append(canvas)
    document.documentElement.append(host)
    it = window.__pengyCursor = { host, canvas, painter: createCursor(canvas) }
  }
  // Shown again each time, which puts it above a dialog opened since.
  if (it.host.matches(':popover-open')) it.host.hidePopover()
  it.host.showPopover()
  it.canvas.style.width = innerWidth + 'px'
  it.canvas.style.height = innerHeight + 'px'
  return it
})()`;

export class PageCursor {
  private at: CursorStep | null = null;
  /** Whether this turn has already waited once for the cursor to arrive. */
  private hasWaited = false;

  constructor(private contents: () => WebContents) {}

  /** Moves it there. Only the first press of a turn waits, so the user sees where the work is; after that it follows along. */
  async move(step: CursorStep): Promise<void> {
    const isWaited = !!step.isClick && !this.hasWaited;
    this.hasWaited ||= isWaited;
    this.at = step;
    await this.draw(step, isWaited);
  }

  /** Puts it back after the page was replaced. */
  async restore(): Promise<void> {
    if (this.at) {
      await this.draw({ ...this.at, isClick: false }, false);
    }
  }

  /** Out of the picture while a screenshot is taken. */
  async setVisible(isVisible: boolean): Promise<void> {
    await this.run(`window.__pengyCursor && (window.__pengyCursor.host.style.visibility = '${isVisible ? '' : 'hidden'}')`);
  }

  async remove(): Promise<void> {
    this.at = null;
    this.hasWaited = false;
    await this.run(`window.__pengyCursor && (window.__pengyCursor.host.remove(), delete window.__pengyCursor)`);
  }

  private async draw({ x, y, label, isClick }: CursorStep, isWaited: boolean): Promise<void> {
    const args = [Math.round(x), Math.round(y), JSON.stringify(label), !!isClick, isWaited].join(', ');
    await this.run(`${DRAW}.painter.move(innerWidth, innerHeight, ${args})`);
  }

  /** For show only, so it never fails an action, nor holds one up for long: a page that is loading may not answer. */
  private async run(code: string): Promise<void> {
    if (this.contents().isDestroyed()) {
      return;
    }

    await Promise.race([
      this.contents()
        .executeJavaScriptInIsolatedWorld(WORLD, [{ code }])
        .catch((e) => console.warn('[browser] Could not draw the cursor:', e.message)),
      new Promise((done) => setTimeout(done, 1000).unref())
    ]);
  }
}
