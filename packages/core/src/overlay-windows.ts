import type { BrowserWindow } from 'electron';

const overlays = new WeakSet<BrowserWindow>();

/** Says a window is a see-through overlay a feature shows over other apps, not one of the app's own windows. */
export const markOverlay = (window: BrowserWindow) => void overlays.add(window);

/** Whether a window is such an overlay. The app's lists of its own windows leave these out. */
export const isOverlay = (window: BrowserWindow) => overlays.has(window);
