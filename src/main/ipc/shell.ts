import { join } from 'node:path';
import type { Deps, Handlers } from './types';
import { computeTearOutBounds, isPointOutsideAllRects } from '../../shared/pane-drag';
import { CliCommand } from '../cli-command';
import { broadcast, push } from '../push';
import { requireDesktop, tryElectron } from './electron-ui';

const CLI_LINK = '/usr/local/bin/mempengy';

/** The channels between the app and the system around it: folders opened from outside, windows, and the `mempengy` command. */
export const shellHandlers = ({ projects, remote }: Deps) => {
  const electron = tryElectron();
  const cli = new CliCommand({
    source: join(process.resourcesPath ?? '', 'bin', 'mempengy'),
    link: CLI_LINK,
    platform: process.platform,
    isPackaged: electron?.app.isPackaged ?? false
  });

  return {
    'places:list': () => remote?.list() ?? [],
    'places:libraries': () => remote?.libraries() ?? [],
    'places:invoke': (_e, id, channel, args) => {
      if (!remote) {
        throw new Error('Cloud connections are only available in Desktop');
      }

      return remote.invoke(id, channel, args);
    },
    'places:remove': async (_e, id) => {
      await remote?.remove(id);
      broadcast('places:changed', null);
    },
    'app:environment': () => ({
      surface: electron ? 'electron' : 'web',
      platform: electron ? process.platform : 'server',
      capabilities: electron ? ['localFolders', 'windowTearOut'] : ['livestreamBrowser'],
      appVersion: electron?.app.getVersion() ?? '0.1.0'
    }),
    'app:takeOpenRequest': async () => {
      if (!electron) {
        return null;
      }

      const { resolveFolder, takeOpenFolder } = await import('../open-folder');
      const folder = takeOpenFolder();
      if (!folder) {
        return null;
      }

      const onFolder = (await projects.tree()).projects.filter(
        (project) => project.mode === 'code' && project.folderPath && resolveFolder(project.folderPath) === folder
      );

      return { folder, projectIds: onFolder.map((project) => project.id) };
    },
    'windows:id': (e) => {
      const desktop = tryElectron();
      if (desktop) {
        return desktop.BrowserWindow.fromWebContents(e.sender)?.id ?? 0;
      }

      // Give each WebSocket clientId a stable non-zero numeric ID so tabs do not collide on `0`.
      const raw = String(e.sender ?? '');
      let hash = 0;
      for (let i = 0; i < raw.length; i++) {
        hash = (hash * 31 + raw.charCodeAt(i)) | 0;
      }

      return Math.abs(hash) || 1;
    },
    'windows:close': (e) => {
      const win = tryElectron()?.BrowserWindow.fromWebContents(e.sender);
      if (win && !win.isDestroyed()) {
        win.close();
      }
    },
    'windows:setDragActive': async (_e, isActive, title) => {
      const desktop = tryElectron();
      if (!desktop) {
        return;
      }

      broadcast('drag:active', isActive);

      const { setTearOutCueActive } = await import('../drag-indicator');
      const { appWindows } = await import('../window');
      setTearOutCueActive(isActive, title, () => appWindows().map((window) => window.getBounds()));
    },
    'windows:paneMovedOut': async (_e, sourceWindowId, sourcePaneId) => {
      if (!tryElectron()) {
        return;
      }

      const { appWindows } = await import('../window');
      const sourceWindow = appWindows().find((window) => window.id === sourceWindowId);
      if (sourceWindow) {
        push(sourceWindow.webContents, 'pane:close', { paneId: sourcePaneId });
      }
    },
    'windows:tearOut': async (e, payload) => {
      const { BrowserWindow, screen } = requireDesktop('Window tear-out');
      // The cursor may already have moved by the time the desktop modules finish loading.
      const cursor = payload.dropPoint ?? screen.getCursorScreenPoint();
      const { setTearOutCueActive } = await import('../drag-indicator');
      const { appWindows, createWindow } = await import('../window');
      setTearOutCueActive(false);
      const rects = appWindows().map((window) => window.getBounds());
      if (!isPointOutsideAllRects(cursor, rects)) {
        return false;
      }

      const display = screen.getDisplayNearestPoint(cursor);
      const bounds = computeTearOutBounds(cursor, display.workArea);
      const spawned = createWindow({
        initialThreadId: payload.threadId,
        hasInitialThread: true,
        sidebarOpen: false,
        paneState: payload.paneState,
        bounds
      });
      spawned.focus();

      const sourceWindow = BrowserWindow.fromWebContents(e.sender);
      if (sourceWindow && payload.sourcePaneId && !payload.isCopy) {
        push(sourceWindow.webContents, 'pane:close', { paneId: payload.sourcePaneId });
      }

      return true;
    },
    'cli:status': () => cli.status(),
    'cli:install': () => cli.install(),
    'cli:uninstall': () => cli.uninstall()
  } satisfies Partial<Handlers>;
};
