import { ipcMain, powerMonitor } from 'electron';
import { oauthThemeTokensCss } from '@mempengy/themes/active-tokens';
import { initializeOAuthThemeTokens } from '@mempengy/core/oauth-page';
import { availableParallelism, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { scheduleStartupTasks } from '@mempengy/core/startup-maintenance';
import type { Library } from '@mempengy/core/boot/library';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openAgentState } from '@mempengy/core/boot/agent';
import { createProcessExtensions, type Extensions } from '@mempengy/core/boot/extensions';
import { createElectronHandlers } from '@mempengy/core/boot/handlers';
import { createProcessModels, type Models } from '@mempengy/core/boot/models';
import { routeToUsers } from '@mempengy/core/boot/routing';
import type { SessionStore } from '@mempengy/core/sessions';
import { createSessions } from '@mempengy/core/boot/runs';
import { createServices } from '@mempengy/core/boot/services';
import { readDesktopGitConfig } from '@mempengy/core/git-hosting/admin-config';
import { createAppFrames, createProcessStores } from '@mempengy/core/boot/stores';
import { createUserContainer, openUserScope, type AppUserContainer, type ProcessScope } from '@mempengy/core/boot/user';
import { CLOSE_USERS_TIMEOUT_MS, UserContainers } from '@mempengy/core/boot/user-containers';
import { electronSinkRegistry, type WindowHandler } from '@mempengy/core/ipc';
import { LOCAL_OWNER_ID, runAsOwner } from '@mempengy/core/ownership';
import { mainFeatures } from '@mempengy/features/main';
import { notifyWhenAway } from './notify';
import type { AppPaths } from '@mempengy/core/paths';
import type { Shutdown } from '@mempengy/core/shutdown';
import { appWindows, mainWindow } from '@mempengy/core/window';
import { windowEvents } from '@mempengy/core/window-observers';
import type { RemoteManager } from '@mempengy/core/remote/manager';

const MODEL_REFRESH_MS = 60 * 60 * 1000;

async function refreshModels(paths: AppPaths, models: Models) {
  const stamp = join(paths.config, 'models-refreshed-at');
  const last = await stat(stamp).then(
    (stats) => stats.mtimeMs,
    () => 0
  );
  if (Date.now() - last > MODEL_REFRESH_MS) {
    await models.providers.refreshStoredModels();
    await writeFile(stamp, '');
  }
}

function scheduleMaintenance({
  paths,
  models,
  extensions,
  sessions,
  shutdown
}: {
  paths: AppPaths;
  models: Models;
  extensions: Extensions;
  sessions: SessionStore;
  shutdown: Shutdown;
}) {
  const modestHardware = availableParallelism() <= 4 || totalmem() <= 8 * 1024 ** 3;
  let previous = performance.eventLoopUtilization();
  const stop = scheduleStartupTasks(
    [
      // The first run also prepares its own skills, even when this warmup is deferred.
      { name: 'skills', run: () => extensions.skillSources(null) },
      { name: 'usage', run: () => models.appData.usage.prune() },
      // A slow provider must not hold up local work.
      { name: 'models', run: () => refreshModels(paths, models) },
      { name: 'marketplaces', run: () => extensions.plugins.prepareMarketplaces() }
    ],
    () => {
      const current = performance.eventLoopUtilization();
      const { utilization } = performance.eventLoopUtilization(current, previous);
      previous = current;
      const thermal = process.platform === 'darwin' ? powerMonitor.getCurrentThermalState() : 'unknown';

      return {
        idleSeconds: powerMonitor.getSystemIdleTime(),
        constrained: modestHardware || powerMonitor.isOnBatteryPower() || thermal === 'fair',
        busy: utilization > 0.5 || sessions.hasRunningChat() || thermal === 'serious' || thermal === 'critical'
      };
    }
  );
  shutdown.add('maintenance', stop);
}

/** Everything the app makes once. The desktop app has one user, but is made the way every app is (docs/user-scopes.md). */
async function bootProcess(paths: AppPaths, library: Library, shutdown: Shutdown): Promise<ProcessScope> {
  const models = createProcessModels(paths, shutdown, library);
  const stores = createProcessStores(paths, models);
  const extensions = createProcessExtensions(paths, shutdown);
  // An administrator may list their company's git servers, and the OAuth apps registered on them, in `git.yaml` beside the settings.
  const gitConfig = readDesktopGitConfig(join(paths.config, 'git.yaml'));
  if (gitConfig.problem) {
    console.warn('[git] git.yaml was not read:', gitConfig.problem);
  }

  const gitProviders = mainFeatures.flatMap((feature) => feature.gitProviders ?? []);
  const services = createServices(
    models,
    shutdown,
    { paths, providers: gitProviders, admin: gitConfig.config, configProblem: gitConfig.problem },
    notifyWhenAway
  );
  const agentState = await openAgentState({ models, stores, services, features: mainFeatures }, shutdown);

  return { paths, mainFeatures, models, stores, extensions, services, sessions: createSessions(models), agentState };
}

interface DesktopContainer extends AppUserContainer {
  maintenance: { models: Models; extensions: Extensions };
}

/** The one user's container. Its handlers take `ipcMain`'s event where the contract names a sender. */
async function openDesktopUser(
  processScope: ProcessScope,
  ownerId: string,
  { library, remote, sinkFor }: { library: Library; remote?: RemoteManager; sinkFor: ReturnType<typeof electronSinkRegistry> }
): Promise<DesktopContainer> {
  const scope = await openUserScope(processScope, ownerId, {
    remote,
    projects: library.projects,
    frames: createAppFrames(),
    agentPlatform: {
      notifyWhenAway,
      observeWindows: (observers) => observers.forEach((observer) => windowEvents.observe(observer as Parameters<typeof windowEvents.observe>[0], appWindows()))
    },
    captureMainFrame: () => mainWindow()?.webContents.mainFrame
  });
  const handlers = await createElectronHandlers(scope.parts, sinkFor);
  const { models, extensions } = scope.parts;

  return { ...createUserContainer(scope, handlers as unknown as AppUserContainer['handlers']), maintenance: { models, extensions } };
}

/** Everything the app is made of, built after the window is already loading. Handlers are registered last; until then the preload holds requests back. */
export async function boot(paths: AppPaths, library: Library, shutdown: Shutdown, remote?: RemoteManager): Promise<void> {
  initializeOAuthThemeTokens(oauthThemeTokensCss);
  const processScope = await bootProcess(paths, library, shutdown);
  const sinkFor = electronSinkRegistry();
  const containers = new UserContainers<DesktopContainer>((ownerId) =>
    runAsOwner(ownerId, () => openDesktopUser(processScope, ownerId, { library, remote, sinkFor }))
  );
  routeToUsers(processScope, containers, shutdown);
  shutdown.add('users', () => containers.closeAll(), CLOSE_USERS_TIMEOUT_MS);
  const local = await containers.of(LOCAL_OWNER_ID);
  for (const channel of Object.keys(local.handlers)) {
    ipcMain.handle(channel, (e, ...args) =>
      containers.use(LOCAL_OWNER_ID, (container) => (container.handlers[channel] as unknown as WindowHandler)(e, ...args))
    );
  }

  scheduleMaintenance({ paths, ...local.maintenance, sessions: processScope.sessions, shutdown });
}
