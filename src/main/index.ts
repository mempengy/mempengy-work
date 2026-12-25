import * as dev from './dev';
import { registerFrameScheme } from './shown-protocol';
import { app, ipcMain, type BrowserWindow } from 'electron';
import { mkdirSync } from 'node:fs';
import { enableCompileCache, flushCompileCache } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { listenForOpenFolder } from './open-folder';
import { APP_ID, appPaths } from './paths';
import { applyPendingReset } from './stored-data';
import { createWindow, mainWindow } from './window';
import { theme } from '../themes/active';
import { icon } from '../themes/active-icon';

// PENGY_USER_DATA points a test run at a scratch folder, so it never touches real chats.
const override = process.env['PENGY_USER_DATA'] || dev.isolatedRoot();
const root = override || join(app.getPath('appData'), APP_ID);
const paths = appPaths(root, override || process.platform !== 'darwin' ? join(root, 'cache') : join(homedir(), 'Library', 'Caches', APP_ID));
app.setName(theme.brand.appName);
mkdirSync(paths.browser, { recursive: true });
app.setPath('userData', paths.browser);

// One running copy per data folder: a second one would keep open, and write back, what the first deletes. The lock lives in `userData`.
const isFirstInstance = app.requestSingleInstanceLock();
if (isFirstInstance) {
  applyPendingReset(paths);
  for (const dir of [paths.history, paths.config, paths.user, paths.workspaces]) {
    mkdirSync(dir, { recursive: true });
  }
} else {
  console.log('[startup] Another copy is already running.');
  app.exit(0);
}

registerFrameScheme();
listenForOpenFolder();
// Compiling `./bootstrap` is most of the time the window cannot be moved after it opens; from the second launch on the compiled
// code comes from disk instead. Kept with Chromium's caches, which sandboxed commands cannot write, since this process runs it.
enableCompileCache(join(paths.browser, 'compiled-code'));

/**
 * This file stays small so the window can open before the rest of the main process is loaded: the agent, providers, stores
 * and tools live in `./bootstrap`, which is imported once the window shows: loading it keeps this process busy for a few hundred
 * milliseconds, and the page can neither load nor appear meanwhile. The window's preload holds every request back until `app:ready` answers, so
 * the renderer can start at once and still never meets a missing handler.
 */
let booted: () => void;
const ready = new Promise<void>((resolve) => (booted = resolve));
ipcMain.handle('app:ready', () => ready);

/** The longest the rest of the app waits for the page: a dev server that is down must not keep it from starting. */
const PAGE_WAIT_MS = 2000;

/** Settles once the window is on screen with its first paint, or the page failed to load, or it took too long. */
const windowShown = (win: BrowserWindow | undefined) =>
  new Promise<void>((resolve) => {
    if (!win) {
      return resolve();
    }

    const timer = setTimeout(resolve, PAGE_WAIT_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };

    // Not `dom-ready` or `ready-to-show`: macOS puts the window on screen a little after `show()` is called, and an import that
    // starts before then keeps it hidden until the import is done.
    win.once('show', () => setImmediate(done));
    win.webContents.once('did-fail-load', done);
    win.once('closed', done);
  });

/** Milliseconds since the process started, for the startup line in the log. */
const sinceStart = () => Math.round(Date.now() - (process.getCreationTime() ?? Date.now()));

app.on('second-instance', () => {
  const win = mainWindow();
  if (!win) {
    if (app.isReady()) {
      createWindow();
    }

    return;
  }

  if (win.isMinimized()) {
    win.restore();
  }

  win.show();
  win.focus();
});

app.whenReady().then(async () => {
  if (!isFirstInstance) {
    return;
  }

  if (process.platform === 'darwin') {
    app.dock?.setIcon(icon);
  }

  if (await dev.runStandalone(paths)) {
    return;
  }

  createWindow();
  app.on('activate', () => {
    if (!mainWindow()) {
      createWindow();
    }
  });
  await windowShown(mainWindow());
  const shown = sinceStart();
  try {
    const { boot } = await import('./bootstrap');
    const loaded = sinceStart();
    await boot(paths);
    // Written now rather than at quit, which a crash or a forced quit would skip.
    flushCompileCache();
    console.log(`[startup] window ${shown} ms, code loaded ${loaded} ms, ready ${sinceStart()} ms`);
  } catch (e) {
    console.error('[startup] The app failed to start:', e);
  } finally {
    booted();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
