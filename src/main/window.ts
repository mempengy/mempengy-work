import { BrowserWindow, screen, shell, type Rectangle } from 'electron';
import { join } from 'node:path';
import * as dev from './dev';
import { NO_ACCESS, type BrowserAccess } from './browser/access';
import { BrowserManager } from './browser/manager';
import { isOverlay } from './overlay-windows';
import { isDragIndicator } from './drag-indicator';
import { broadcast } from './push';
import { theme } from '../themes/active';

export interface CreateWindowOptions {
  initialThreadId?: string | null;
  hasInitialThread?: boolean;
  sidebarOpen?: boolean;
  /** What the pane the window was torn out of had, for its first pane. Only the renderer reads it. */
  paneState?: unknown;
  bounds?: Rectangle;
}

let browser: BrowserManager | undefined;
let browserAccess: BrowserAccess | undefined;
let lastFocusedWindowId: number | null = null;

/** The window opens before the rest of the app is built; until this is called, nothing local is reachable. */
export const setBrowserAccess = (access: BrowserAccess) => {
  browserAccess = access;
};

const accessNow = () => browserAccess ?? NO_ACCESS;
const laterAccess: BrowserAccess = {
  listeningPorts: (threadId) => accessNow().listeningPorts(threadId),
  isOffline: (threadId) => accessNow().isOffline(threadId),
  rootsOf: (threadId) => accessNow().rootsOf(threadId),
  get deniedPaths() {
    return accessNow().deniedPaths;
  }
};

/** The window's browser tabs, once a window exists. */
export const getBrowser = () => browser;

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

/** Settles once the main process has loaded. Until then no window is shown, since one that showed could not be moved. */
let appLoaded: Promise<void> = Promise.resolve();

/** Keeps windows hidden until `loaded` settles. */
export function showWindowsAfter(loaded: Promise<void>): void {
  appLoaded = loaded;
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
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  if (!browser) {
    browser = new BrowserManager(win, (e) => broadcast('browser:event', e), { access: laterAccess });
  }

  win.on('focus', () => {
    lastFocusedWindowId = win.id;
  });
  win.webContents.on('did-navigate', () => browser?.hideIn(win));
  // Before it has closed: a page cannot be taken out of a window that is gone.
  win.on('close', () => {
    const next = appWindows().find((window) => window !== win);
    if (next) {
      browser?.leaveWindow(win, next);
    }
  });
  win.on('closed', () => {
    if (lastFocusedWindowId === win.id) {
      lastFocusedWindowId = appWindows()[0]?.id ?? null;
    }

    if (appWindows().length === 0) {
      browser?.destroy();
      browser = undefined;
    }
  });

  dev.attachToWindow(win);
  win.on('ready-to-show', () => void appLoaded.then(() => win.isDestroyed() || win.show()));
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
    win.loadFile(join(import.meta.dirname, '../renderer/index.html'), query ? { query } : undefined);
  }

  return win;
}
