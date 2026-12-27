/** Windows of ours that show what the agent does on the desktop. The agent is refused them, and window screenshots leave them out. */
import { createRequire } from 'node:module';
import type * as Electron from 'electron';
import type { BrowserWindow, Rectangle } from 'electron';
import { markOverlay } from '../../../src/feature-api/main';

const nodeRequire = createRequire(import.meta.url);

export const page = (html: string) => `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;

/** A see-through window that never takes focus. It is not shown yet. */
export function floating(bounds: Rectangle): BrowserWindow {
  const electron = nodeRequire('electron') as typeof Electron;
  const window = new electron.BrowserWindow({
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
    webPreferences: { sandbox: true, backgroundThrottling: false }
  });
  markOverlay(window);

  return window;
}
