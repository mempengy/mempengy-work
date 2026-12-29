import { BrowserWindow, screen, shell, type Rectangle } from 'electron';
import { basename, join } from 'node:path';
import { windowEvents } from './window-observers';
import { isOverlay } from './overlay-windows';
import { isDragIndicator } from './drag-indicator';
import { theme } from '@mempengy/themes/active';

export interface CreateWindowOptions {
  initialThreadId?: string | null;
  hasInitialThread?: boolean;
  sidebarOpen?: boolean;
  /** What the pane the window was torn out of had, for its first pane. Only the renderer reads it. */
  paneState?: unknown;
  bounds?: Rectangle;
}

// oxlint-disable-next-line user-scopes/no-module-state -- Desktop's own windows: there is one user there, and a server makes none.
let lastFocusedWindowId: number | null = null;

/** Every open app window (excluding computer-use overlays and the drag indicator pill). */
export const appWindows = () => BrowserWindow.getAllWindows().filter((window) => !isOverlay(window) && !isDragIndicator(window) && !window.isDestroyed());

/** The active (most recently focused) app window, or the first open one. */
export const mainWindow = () => {
  const windows = appWindows();
  if (lastFocusedWindowId !== null) {
    const focused = windows.find((window) => window.id === lastFocusedWindowId);
    if (focused) {
      return focused;
    }
  }

  return windows[0];
};

function buildWindowQuery(options?: CreateWindowOptions): Record<string, string> | undefined {
  if (!options) {
    return undefined;
  }

  const query: Record<string, string> = {};
  if (options.hasInitialThread) {
    query['threadId'] = options.initialThreadId ?? '';
  }

  if (options.sidebarOpen === false) {
    query['sidebar'] = '0';
  }

  if (options.paneState) {
    query['paneState'] = JSON.stringify(options.paneState);
  }

  return Object.keys(query).length > 0 ? query : undefined;
}

/** The `out/main` directory, even when Rollup places this module inside `out/main/chunks/`. */
const mainDir = basename(import.meta.dirname) === 'chunks' ? join(import.meta.dirname, '..') : import.meta.dirname;

// oxlint-disable-next-line user-scopes/no-module-state -- Desktop's own windows: there is one user there, and a server makes none.
let onWindowCreated: ((win: BrowserWindow) => void) | undefined;

/** The app registers one callback for every window made here (developer-only attachments, for instance). */
export function setWindowCreatedHook(hook: ((win: BrowserWindow) => void) | undefined): void {
  onWindowCreated = hook;
}

export function createWindow(options?: CreateWindowOptions): BrowserWindow {
  const bounds = options?.bounds ?? screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: 420,
    minHeight: 600,
    show: false,
    title: theme.brand.appName,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    vibrancy: 'sidebar',
    visualEffectState: 'followWindow',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(mainDir, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  windowEvents.created(win);
  win.on('focus', () => {
    lastFocusedWindowId = win.id;
  });
  win.webContents.on('did-navigate', () => windowEvents.navigated(win));
  // Before it has closed: a page cannot be taken out of a window that is gone.
  win.on('close', () => {
    const next = appWindows().find((window) => window !== win);
    if (next) {
      windowEvents.closing(win, next);
    }
  });
  win.on('closed', () => {
    if (lastFocusedWindowId === win.id) {
      lastFocusedWindowId = appWindows()[0]?.id ?? null;
    }

    if (appWindows().length === 0) {
      windowEvents.allClosed();
    }
  });

  onWindowCreated?.(win);
  win.on('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);

    return { action: 'deny' };
  });

  const query = buildWindowQuery(options);
  if (process.env['ELECTRON_RENDERER_URL']) {
    const url = new URL(process.env['ELECTRON_RENDERER_URL']);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        url.searchParams.set(key, value);
      }
    }

    win.loadURL(url.toString());
  } else {
    win.loadFile(join(mainDir, '../renderer/index.html'), query ? { query } : undefined);
  }

  return win;
}
