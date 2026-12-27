/**
 * The window the agent's cursor is drawn in: just big enough for the arrow, its ring and its label. It is an ordinary window kept
 * directly above the one worked in, so macOS itself covers it with whatever covers that window. It is for show only: it lets every
 * click through, and never takes focus.
 */
import { createRequire } from 'node:module';
import type * as Electron from 'electron';
import type { BrowserWindow } from 'electron';
import { errorMessage } from '@mempengy/shared/feature-api/shared';
import { CURSOR_PAINTER } from '@mempengy/feature-api/main';
import { frameFor, type CursorSurface, type Point } from './cursor';
import { floating, page } from './floating';

const nodeRequire = createRequire(import.meta.url);

/** The margin leaves room for the ring around the tip. The rest is the label, beside and below it. */
const SIZE = { width: 300, height: 96, margin: 28 };

const PAGE = `<body style="margin:0;overflow:hidden"><canvas id=cv style="position:fixed;inset:0;width:100%;height:100%"></canvas><script>
${CURSOR_PAINTER}
window.cursor = createCursor(document.getElementById('cv'))
// The scale changes when the window goes to another display.
addEventListener('resize', () => cursor.redraw())
</script></body>`;

export async function openCursorWindow(): Promise<CursorSurface> {
  const window: BrowserWindow = floating({ x: 0, y: 0, width: SIZE.width, height: SIZE.height });
  window.setIgnoreMouseEvents(true);
  // Without this, macOS keeps it out of a full-screen app's Space. It is hidden whenever its target is not on screen, so it does not
  // show up on other Spaces. Skipping the transform keeps the app's Dock icon.
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  await window.loadURL(page(PAGE));

  let drawnTip: Point | null = null;
  const run = (code: string) => {
    if (!window.isDestroyed()) {
      window.webContents.executeJavaScript(`${code}; undefined`).catch((e) => console.warn('[computer] Could not draw the cursor:', errorMessage(e)));
    }
  };

  return {
    place(point) {
      if (window.isDestroyed()) {
        return;
      }

      const electron = nodeRequire('electron') as typeof Electron;
      const display = electron.screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) });
      const { corner, tip } = frameFor(point, display.bounds, SIZE);
      window.setBounds({ ...corner, width: SIZE.width, height: SIZE.height });
      // The tip only moves inside the window near the edges of a display.
      if (drawnTip?.x !== tip.x || drawnTip.y !== tip.y) {
        drawnTip = tip;
        run(`cursor.place(${SIZE.width}, ${SIZE.height}, ${tip.x}, ${tip.y})`);
      }
    },
    stackAbove(windowId) {
      if (!window.isDestroyed()) {
        window.moveAbove(`window:${windowId}:0`);
      }
    },
    setLabel: (text) => run(`cursor.label(${JSON.stringify(text)})`),
    press: () => run('cursor.press()'),
    hide() {
      if (!window.isDestroyed()) {
        window.hide();
      }
    },
    close() {
      if (!window.isDestroyed()) {
        window.destroy();
      }
    }
  };
}
