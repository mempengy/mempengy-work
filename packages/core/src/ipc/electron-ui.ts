import { createRequire } from 'node:module';
import type * as Electron from 'electron';

const loadCjs = createRequire(import.meta.url);

/**
 * Lazy loader for Electron runtime modules used by desktop-only IPC fallbacks (dialogs, shell, BrowserWindow).
 * Returns `null` when running in headless Node.js (`mempengy-server`).
 */
export function tryElectron(): typeof Electron | null {
  if (!process.versions['electron']) {
    return null;
  }

  try {
    return loadCjs('electron') as typeof Electron;
  } catch {
    return null;
  }
}

export function requireDesktop(action: string): typeof Electron {
  const electron = tryElectron();
  if (!electron) {
    throw new Error(`${action} is only available in the desktop app.`);
  }

  return electron;
}
