import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/**
 * Lazy loader for Electron runtime modules used by desktop-only IPC fallbacks (dialogs, shell, BrowserWindow).
 * Returns `null` when running in headless Node.js (`mempengy-server`).
 */
export function tryElectron(): typeof import('electron') | null {
  if (!process.versions['electron']) {
    return null;
  }

  try {
    return require('electron') as typeof import('electron');
  } catch {
    return null;
  }
}

export function requireDesktop(action: string): typeof import('electron') {
  const electron = tryElectron();
  if (!electron) {
    throw new Error(`${action} is only available in the desktop app.`);
  }

  return electron;
}
