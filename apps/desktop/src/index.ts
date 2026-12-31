import type { Library } from '@mempengy/core/boot/library';
import { Shutdown } from '@mempengy/core/shutdown';
import * as dev from './dev';
import { registerFrameScheme } from '@mempengy/core/frame-scheme';
import { app, dialog, ipcMain, safeStorage, shell, type BrowserWindow } from 'electron';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { enableCompileCache, flushCompileCache } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { listenForOpenFolder } from '@mempengy/core/open-folder';
import { APP_ID, appPaths } from '@mempengy/core/paths';
import { applyPendingReset } from '@mempengy/core/stored-data';
import { createWindow, mainWindow, setWindowCreatedHook } from '@mempengy/core/window';
import { theme } from '@mempengy/themes/active';
import { icon } from '@mempengy/themes/active-icon';
import { RemoteHosts } from '@mempengy/core/remote/hosts';
import { discoverRemoteHost, exchangePairingCode, parsePairingLink } from '@mempengy/core/remote/pair';
import { SecretStore } from '@mempengy/core/settings/secrets';
import { RemoteManager } from '@mempengy/core/remote/manager';
import { broadcast } from '@mempengy/core/push';

// PENGY_USER_DATA points a test run at a scratch folder, so it never touches real chats.
setWindowCreatedHook(dev.attachToWindow);
const override = process.env['PENGY_USER_DATA'] || dev.isolatedRoot();
const root = override || join(app.getPath('appData'), APP_ID);
const paths = appPaths(root, override || process.platform !== 'darwin' ? join(root, 'cache') : join(homedir(), 'Library', 'Caches', APP_ID));
let remoteHosts: RemoteHosts | undefined;
let remoteManager: RemoteManager | undefined;
let pendingPairing = Promise.resolve();

function handlePairingLink(link: string) {
  pendingPairing = pendingPairing.then(async () => {
    try {
      const request = parsePairingLink(link);
      await app.whenReady();
      const answer = await dialog.showMessageBox({
        type: 'question',
        title: 'Connect cloud',
        message: 'Connect to this cloud?',
        detail: request.server,
        buttons: ['Connect', 'Cancel'],
        defaultId: 1,
        cancelId: 1
      });
      if (answer.response !== 0 || !remoteHosts) {
        return;
      }

      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('Secure credential storage is unavailable.');
      }

      const host = await discoverRemoteHost(request.server);
      const credential = await exchangePairingCode(request);
      const connected = remoteManager?.saveConnection(request.server, host, credential);
      const targetWindow = mainWindow();
      if (targetWindow) {
        if (targetWindow.isMinimized()) {
          targetWindow.restore();
        }

        targetWindow.show();
        targetWindow.focus();
      }

      broadcast('places:changed', connected ? { openPlaceId: connected.id } : null);
    } catch {
      await app.whenReady();
      await dialog.showMessageBox({
        type: 'error',
        title: 'Could not connect cloud',
        message: 'The connection link is invalid, expired, or unavailable. Try again from the cloud.'
      });
    }
  });
}

app.on('open-url', (event, url) => {
  event.preventDefault();
  handlePairingLink(url);
});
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
// Compiling `./bootstrap` keeps the main process busy for a moment, and a window on screen meanwhile cannot be moved. Node's compile
// cache keeps the compiled code from one launch to the next, in `userData`, which sandboxed commands cannot write.
const compiledCode = join(paths.browser, 'compiled-code');
/** Says which build the cache was last filled by: a new build compiles again, as does a first launch. */
const cacheStamp = join(compiledCode, 'filled-by');
const buildStamp = `${app.getVersion()} ${statSync(fileURLToPath(import.meta.url)).mtimeMs}`;
const isCodeCompiled = existsSync(cacheStamp) && readFileSync(cacheStamp, 'utf8') === buildStamp;
enableCompileCache(compiledCode);

/** The longest a first launch waits for the compiling thread before it carries on without. */
const COMPILE_WAIT_MS = 15_000;

/**
 * Compiles the app's code on another thread, into the cache, while the window shows and can be moved. The thread loads the code until
 * it reaches `electron`, which only the main process has: the load stops there, before anything in the code has run, and the thread
 * exits. The main thread then loads the same code from the cache. Resolves, whatever happens, when the thread is done.
 */
function compileOnAnotherThread(): Promise<void> {
  const folder = fileURLToPath(new URL('.', import.meta.url));
  const file = readdirSync(folder).find((name) => /^bootstrap-.*\.js$/.test(name));
  if (!file) {
    return Promise.resolve();
  }

  const source = `
    const { enableCompileCache, flushCompileCache } = require('node:module');
    enableCompileCache(${JSON.stringify(compiledCode)});
    import(${JSON.stringify(pathToFileURL(join(folder, file)).href)}).catch(() => {}).finally(() => {
      flushCompileCache();
      process.exit(0);
    });`;

  return new Promise<void>((resolve) => {
    const worker = new Worker(source, { eval: true });
    const timer = setTimeout(() => void worker.terminate().then(() => resolve()), COMPILE_WAIT_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };

    worker.on('exit', done);
    worker.on('error', done);
  });
}

/**
 * This file stays small so the window can open before the rest of the main process is loaded: the agent, providers, stores
 * and tools live in `./bootstrap`. The draft gets a local snapshot first. Other requests wait for `app:ready`.
 */
let booted: () => void;
const ready = new Promise<void>((resolve) => (booted = resolve));
ipcMain.handle('app:ready', () => ready);
// Leave time for transcript and database writes even if a connector stalls while closing.
const shutdown = new Shutdown(250);
const FORCE_QUIT_MS = 850;
let quitting = false;
let isCleanupComplete = false;
app.on('before-quit', (event) => {
  if (isCleanupComplete) {
    return;
  }

  event.preventDefault();
  if (quitting) {
    return;
  }

  quitting = true;
  // Whatever keeps the process alive after the shutdown steps (a window, a helper process, a native addon) must not leave the icon in the Dock.
  const forceQuit = setTimeout(() => {
    console.warn(`[shutdown] The app was still running ${FORCE_QUIT_MS} ms after quitting began; exiting.`);
    app.exit(0);
  }, FORCE_QUIT_MS);
  void shutdown.run().finally(() => {
    console.log('[shutdown] done; quitting');
    isCleanupComplete = true;
    app.quit();
  });
  forceQuit.unref();
});
let publishLibrary: (value: Library | null) => void;
const libraryReady = new Promise<Library | null>((resolve) => (publishLibrary = resolve));
// Only this read-only snapshot is available before all handlers have been registered.
ipcMain.handle('app:library', async () => {
  const library = await libraryReady;
  if (!library?.onboarded) {
    return null;
  }

  return { tree: await library.projects.tree(), page: await library.threads.page(0, 50) };
});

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

app.on('second-instance', (_event, argv) => {
  // The stores are closed once quitting has begun: a window opened now would fail on them.
  if (quitting) {
    return;
  }

  const link = argv.find((argument) => argument.startsWith('mempengy://'));
  if (link) {
    handlePairingLink(link);
  }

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

  const secrets = new SecretStore(join(paths.config, 'remote-secrets.json'), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plainText) => safeStorage.encryptString(plainText).toString('base64'),
    decrypt: (encryptedText) => safeStorage.decryptString(Buffer.from(encryptedText, 'base64'))
  });
  remoteHosts = new RemoteHosts(join(paths.config, 'remote-hosts.json'), secrets);
  remoteManager = new RemoteManager(
    remoteHosts,
    (placeId, channel, payload) => broadcast('places:event', { placeId, channel, payload }),
    (placeId, status) => {
      broadcast('places:status', { placeId, status });
      if (status === 'connected') {
        // Capabilities first: a cloud that no longer allows lent keys must not be sent one.
        void remoteManager?.refreshCapabilities(placeId).then((isChanged) => isChanged && broadcast('places:changed', null));
      }
    },
    (url) => void shell.openExternal(url)
  );
  remoteManager.setOnPlacesChanged(() => broadcast('places:changed', null));
  shutdown.add('remote', () => remoteManager?.close());
  const startupLink = process.argv.find((argument) => argument.startsWith('mempengy://'));
  if (startupLink) {
    handlePairingLink(startupLink);
  }

  if (process.platform === 'darwin') {
    app.dock?.setIcon(icon);
  }

  if (await dev.runStandalone(paths, async () => (await import('@mempengy/features/main')).mainFeatures)) {
    return;
  }

  createWindow();
  app.on('activate', () => {
    if (quitting) {
      return;
    }

    if (!mainWindow()) {
      createWindow();
    }
  });
  await windowShown(mainWindow());

  const started = sinceStart();
  try {
    const compilation = isCodeCompiled ? Promise.resolve() : compileOnAnotherThread();
    const { openLibrary } = await import('@mempengy/core/boot/library');
    const library = await openLibrary(paths, shutdown);
    publishLibrary(library);
    await compilation;
    const { boot } = await import('./bootstrap');
    const loaded = sinceStart();
    await boot(paths, library, shutdown, remoteManager);
    // Written now rather than at quit, which a crash or a forced quit would skip.
    flushCompileCache();
    writeFileSync(cacheStamp, buildStamp);
    console.log(
      `[startup] ${isCodeCompiled ? 'compiled already' : 'compiled on another thread'}, window shown by ${started} ms, code loaded ${loaded} ms, ready ${sinceStart()} ms`
    );
  } catch (e) {
    console.error('[startup] The app failed to start:', e);
  } finally {
    publishLibrary(null);
    booted();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
