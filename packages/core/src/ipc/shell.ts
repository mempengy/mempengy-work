import { join } from 'node:path';
import type { Deps, Handlers } from './types';
import { computeTearOutBounds, isPointOutsideAllRects } from '@mempengy/shared/pane-drag';
import { CliCommand } from '../cli-command';
import { broadcast, push } from '../push';
import { requireDesktop, tryElectron } from './electron-ui';

const CLI_LINK = '/usr/local/bin/mempengy';

/** The channels between the app and the system around it: folders opened from outside, windows, and the `mempengy` command. */
export const shellHandlers = ({ projects, remote, settings }: Pick<Deps, 'projects' | 'remote' | 'settings'>) => {
  const electron = tryElectron();
  const cli = new CliCommand({
    source: join(process.resourcesPath ?? '', 'bin', 'mempengy'),
    link: CLI_LINK,
    platform: process.platform,
    isPackaged: electron?.app.isPackaged ?? false
  });

  remote?.setLocalKeys((providerId) => {
    const credential = settings.getCredential(providerId);
    if (credential?.kind === 'apiKey') {
      return { key: credential.apiKey, kind: 'apiKey' };
    }

    return credential?.kind === 'oauth' ? { key: credential.accessToken, kind: 'oauth' } : undefined;
  });

  remote?.setOnTunnelsChanged((tunnels) => broadcast('tunnels:changed', tunnels));

  return {
    'places:localProviders': () => {
      return settings
        .public()
        .providers.filter((provider) => {
          if (!provider.isShareable) {
            return false;
          }

          const credential = settings.getCredential(provider.id);

          return !!credential && (credential.kind === 'apiKey' || credential.kind === 'oauth');
        })
        .map((provider) => ({ id: provider.id, label: provider.label }));
    },
    'places:shareKey': async (_event, id, providerId = 'openai') => {
      if (!remote) {
        throw new Error('Connect this provider on your computer first.');
      }

      await remote.shareKey(id, providerId);

      return remote.invokeScoped(id, 'settings:get', []) as Promise<ReturnType<typeof settings.public>>;
    },
    'places:connect': async (_e, id, url) => {
      const desktop = requireDesktop('Connect cloud');
      const origin = id ? remote?.list().find((host) => host.id === id)?.url : url;
      if (!origin) {
        throw new Error('Choose a cloud to connect');
      }

      const { remoteOrigin } = await import('../remote/hosts');
      const { discoverRemoteHost, signInWithOAuth, signInWithBrowser } = await import('../remote/pair');
      const server = remoteOrigin(origin);
      const discovery = await discoverRemoteHost(server);
      const open = (address: string) => desktop.shell.openExternal(address);
      const credential = discovery.auth === 'oauth' ? await signInWithOAuth(server, discovery, open) : await signInWithBrowser(server, open);
      remote?.saveConnection(server, discovery, credential);
      broadcast('places:changed', null);
    },
    'places:list': async () => (remote ? remote.listWithIdentity() : []),
    'places:libraries': () => remote?.libraries() ?? [],
    'places:library': (_e, id) => {
      if (!remote) {
        throw new Error('Cloud connections are only available in Desktop');
      }

      return remote.library(id);
    },
    'places:invoke': (e, id, channel, args) => {
      if (!remote) {
        throw new Error('Cloud connections are only available in Desktop');
      }

      // The window that made the call lists again itself; the others are told which cloud changed.
      return remote.invokeScoped(id, channel, args, (change) => {
        for (const win of electron?.BrowserWindow.getAllWindows() ?? []) {
          if (win.webContents !== e.sender) {
            push(win.webContents, 'places:event', { placeId: id, channel: `${change}:changed`, payload: null });
          }
        }
      });
    },
    'places:remove': async (_e, id) => {
      await remote?.remove(id);
      broadcast('places:changed', null);
    },
    'places:getBridgeCapabilities': (_e, id) => remote?.getBridgeCapabilities(id) ?? [],
    'places:setBridgeCapabilities': (_e, id, capabilities) => {
      if (!remote) {
        throw new Error('Cloud connections are only available in Desktop');
      }

      const next = remote.setBridgeCapabilities(id, capabilities);
      broadcast('places:changed', null);

      return next;
    },
    'places:getThreadBridgeCapabilities': (_e, scopedThreadId) => remote?.getThreadBridgeCapabilities(scopedThreadId) ?? [],
    'places:setThreadBridgeCapabilities': (_e, scopedThreadId, capabilities) => {
      if (!remote) {
        throw new Error('Cloud connections are only available in Desktop');
      }

      return remote.setThreadBridgeCapabilities(scopedThreadId, capabilities);
    },
    'tunnels:open': async (_e, threadId, remotePort, shouldOpenBrowser = false) => {
      if (!remote) {
        throw new Error('Port tunneling is only available in Desktop');
      }

      const tunnel = await remote.openTunnel(threadId, remotePort);
      if (shouldOpenBrowser) {
        void requireDesktop('Open tunneled app').shell.openExternal(tunnel.url);
      }

      return tunnel;
    },
    'tunnels:close': (_e, threadId, remotePort) => {
      remote?.closeTunnel(threadId, remotePort);
    },
    'tunnels:list': () => remote?.listTunnels() ?? [],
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

/** What the app says it is running on. */
export const environmentHandlers = () => {
  const electron = tryElectron();

  return {
    'app:environment': () => ({
      surface: electron ? 'electron' : 'web',
      platform: electron ? process.platform : 'server',
      capabilities: electron ? ['localFolders', 'windowTearOut'] : ['livestreamBrowser'],
      appVersion: electron?.app.getVersion() ?? '0.1.0'
    })
  } satisfies Partial<Handlers>;
};
