/** Folders the system asks the app to open: the `mempengy` command, a drop on the Dock icon, Finder's "Open With". */
import { app } from 'electron';
import { realpathSync, statSync } from 'node:fs';
import { push } from './push';
import { createWindow, mainWindow } from './window';

// oxlint-disable-next-line user-scopes/no-module-state -- Desktop's own windows: there is one user there, and a server makes none.
let pending: string | null = null;

/** The folder's real path, spelled as on disk, or null when it is not a folder. */
export function resolveFolder(path: string): string | null {
  try {
    const real = realpathSync.native(path);

    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/** The folder waiting to be opened, once. The last one asked for wins. */
export function takeOpenFolder(): string | null {
  const folder = pending;
  pending = null;

  return folder;
}

/** Must be called before the app is ready: macOS hands a cold launch its folder that early. */
export function listenForOpenFolder() {
  app.on('open-file', (event, path) => {
    event.preventDefault();
    const folder = resolveFolder(path);
    if (!folder) {
      return;
    }

    pending = folder;
    // Not ready yet: start-up makes the window, and the window asks for the folder.
    if (!app.isReady()) {
      return;
    }

    const win = mainWindow();
    if (!win) {
      createWindow();

      return;
    }

    if (win.isMinimized()) {
      win.restore();
    }

    win.show();
    win.focus();
    push(win.webContents, 'app:openRequested', null);
  });
}
