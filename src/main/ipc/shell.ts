import { app, BrowserWindow, screen } from 'electron';
import { join } from 'node:path';
import type { Deps, Handlers } from './types';
import { computeTearOutBounds, isPointOutsideAllRects } from '../../shared/pane-drag';
import { CliCommand } from '../cli-command';
import { setTearOutCueActive } from '../drag-indicator';
import { resolveFolder, takeOpenFolder } from '../open-folder';
import { broadcast, push } from '../push';
import { appWindows, createWindow } from '../window';

const CLI_LINK = '/usr/local/bin/mempengy';

/** The channels between the app and the system around it: folders opened from outside, windows, and the `mempengy` command. */
export const shellHandlers = ({ projects }: Deps) => {
  const cli = new CliCommand({
    source: join(process.resourcesPath, 'bin', 'mempengy'),
    link: CLI_LINK,
    platform: process.platform,
    isPackaged: app.isPackaged
  });

  return {
    'app:takeOpenRequest': () => {
      const folder = takeOpenFolder();
      if (!folder) {
        return null;
      }

      const onFolder = projects
        .tree()
        .projects.filter((project) => project.mode === 'code' && project.folderPath && resolveFolder(project.folderPath) === folder);

      return { folder, projectIds: onFolder.map((project) => project.id) };
    },
    'windows:id': (e) => BrowserWindow.fromWebContents(e.sender)?.id ?? 0,
    'windows:close': (e) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (win && !win.isDestroyed()) {
        win.close();
      }
    },
    'windows:setDragActive': (_e, isActive, title) => {
      broadcast('drag:active', isActive);
      setTearOutCueActive(isActive, title, () => appWindows().map((window) => window.getBounds()));
    },
    'windows:paneMovedOut': (_e, sourceWindowId, sourcePaneId) => {
      const sourceWindow = appWindows().find((window) => window.id === sourceWindowId);
      if (sourceWindow) {
        push(sourceWindow.webContents, 'pane:close', { paneId: sourcePaneId });
      }
    },
    'windows:tearOut': (e, payload) => {
      setTearOutCueActive(false);
      const cursor = screen.getCursorScreenPoint();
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
