/** Windows of ours that show what the agent does on the desktop. The agent is refused them, and window screenshots leave them out. */
import { BrowserWindow, type Rectangle } from 'electron';

const overlays = new WeakSet<BrowserWindow>();

/** Whether a window is one of these, not the app's own. */
export const isOverlay = (window: BrowserWindow) => overlays.has(window);

export const page = (html: string) => `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;

/** A see-through window that never takes focus. It is not shown yet. */
export function floating(bounds: Rectangle): BrowserWindow {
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
    webPreferences: { sandbox: true, backgroundThrottling: false }
  });
  overlays.add(window);

  return window;
}
