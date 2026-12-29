import type { BrowserWindow } from 'electron';

/** What a feature learns about the app's windows. */
export interface WindowObserver {
  created?: (win: BrowserWindow) => void;
  /** The page of the window loaded another document, so what was laid over it is gone. */
  navigated?: (win: BrowserWindow) => void;
  /** Before it closes, with the window that stays. */
  closing?: (win: BrowserWindow, next: BrowserWindow) => void;
  /** The last app window has closed. */
  allClosed?: () => void;
}

// oxlint-disable-next-line user-scopes/no-module-state -- Desktop's own windows: there is one user there, and a server makes none.
const observers: WindowObserver[] = [];

/** Tells every observer about windows as they come and go; `existing` are the windows already open, which count as just made. */
export const windowEvents = {
  observe(observer: WindowObserver, existing: BrowserWindow[]) {
    observers.push(observer);
    existing.forEach((win) => observer.created?.(win));
  },
  created: (win: BrowserWindow) => observers.forEach((observer) => observer.created?.(win)),
  navigated: (win: BrowserWindow) => observers.forEach((observer) => observer.navigated?.(win)),
  closing: (win: BrowserWindow, next: BrowserWindow) => observers.forEach((observer) => observer.closing?.(win, next)),
  allClosed: () => observers.forEach((observer) => observer.allClosed?.())
};
