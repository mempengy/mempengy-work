import { app, BrowserWindow, dialog, Notification, powerMonitor, safeStorage, shell } from 'electron';
import { push } from '../push';
import type { HostPlatform } from './types';

/** Electron implementation of `HostPlatform` for the Desktop app. */
export function createElectronPlatform(): HostPlatform {
  return {
    surface: 'electron',
    appVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    cipher: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plainText: string) => safeStorage.encryptString(plainText).toString('base64'),
      decrypt: (encryptedText: string) => safeStorage.decryptString(Buffer.from(encryptedText, 'base64'))
    },
    openExternal: (url: string) => shell.openExternal(url),
    openPath: (targetPath: string) => shell.openPath(targetPath),
    revealPath: (targetPath: string) => shell.showItemInFolder(targetPath),
    notify: (title: string, body: string) => {
      if (Notification.isSupported()) {
        new Notification({ title, body }).show();
      }
    },
    pickFolder: async () => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const result = win
        ? await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
        : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });

      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    pickSavePath: async (defaultPath: string) => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const result = win ? await dialog.showSaveDialog(win, { defaultPath }) : await dialog.showSaveDialog({ defaultPath });

      return result.canceled ? null : (result.filePath ?? null);
    },
    onSleep: (listener) => {
      powerMonitor.on('suspend', listener);

      return () => void powerMonitor.off('suspend', listener);
    },
    onResume: (listener) => {
      powerMonitor.on('resume', listener);

      return () => void powerMonitor.off('resume', listener);
    },
    broadcast: (channel, payload) => {
      for (const win of BrowserWindow.getAllWindows()) {
        push(win.webContents, channel, payload);
      }
    },
    push: (clientId, channel, payload) => {
      const id = Number(clientId);
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.id === id);

      return push(win?.webContents, channel, payload);
    }
  };
}
