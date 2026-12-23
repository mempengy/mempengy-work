import { BrowserWindow, screen, shell } from 'electron';
import { join } from 'node:path';
import * as dev from './dev';
import { NO_ACCESS, type BrowserAccess } from './browser/access';
import { BrowserManager } from './browser/manager';
import { isOverlay } from './computer/floating';
import { push } from './push';
import { theme } from '../themes/active';

let browser: BrowserManager | undefined;
let browserAccess: BrowserAccess | undefined;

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

/** The app's window. The computer overlay's windows are not it. */
export const mainWindow = () => BrowserWindow.getAllWindows().find((window) => !isOverlay(window));

export function createWindow(): void {
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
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

  browser?.destroy();
  browser = new BrowserManager(win, (e) => push(win.webContents, 'browser:event', e), { access: laterAccess });
  dev.attachToWindow(win);
  win.on('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);

    return { action: 'deny' };
  });

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  }
}
