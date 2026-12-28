import { powerMonitor } from 'electron';
import { oauthThemeTokensCss } from '@mempengy/themes/active-tokens';
import { initializeOAuthThemeTokens } from '@mempengy/core/oauth-page';
import { availableParallelism, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { scheduleStartupTasks } from '@mempengy/core/startup-maintenance';
import type { Library } from '@mempengy/core/boot/library';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createAgent } from '@mempengy/core/boot/agent';
import { createExtensions, type Extensions } from '@mempengy/core/boot/extensions';
import { registerHandlers } from '@mempengy/core/boot/handlers';
import { createModels, type Models } from '@mempengy/core/boot/models';
import type { SessionStore } from '@mempengy/core/sessions';
import { createRuns, createSessions, type Runs } from '@mempengy/core/boot/runs';
import { createServices } from '@mempengy/core/boot/services';
import { createStores } from '@mempengy/core/boot/stores';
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
      { name: 'usage', run: () => models.usageStore.prune() },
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

/** Everything the app is made of, built after the window is already loading. Handlers are registered last; until then the preload holds requests back. */
export async function boot(paths: AppPaths, library: Library, shutdown: Shutdown, remote?: RemoteManager): Promise<void> {
  initializeOAuthThemeTokens(oauthThemeTokensCss);
  const models = createModels(paths, shutdown, library, mainFeatures);
  const stores = createStores(paths, models, library.projects);
  const extensions = createExtensions(paths, models, shutdown);
  const services = createServices(models, shutdown, { paths }, notifyWhenAway);
  // oxlint-disable-next-line prefer-const -- the agent's callbacks name the run coordinator before it is made
  let runs: Runs | undefined;
  // oxlint-disable-next-line prefer-const -- the chat tools query live session state after sessions is made
  let sessions: SessionStore | undefined;
  const agent = await createAgent({
    mainFeatures,
    paths,
    models,
    stores,
    extensions,
    services,
    startRun: (id, text) => runs!.runs.start(id, text),
    stopRun: (id) => runs!.runs.stop(id),
    canWake: (id) => runs!.runs.canWake(id),
    sessionStatus: (id) => sessions?.statusOf(id) ?? null,
    shutdown,
    platform: {
      notifyWhenAway,
      observeWindows: (observers) => observers.forEach((observer) => windowEvents.observe(observer as Parameters<typeof windowEvents.observe>[0], appWindows()))
    }
  });
  sessions = createSessions({ models, stores, extensions, agent: agent.agent, features: agent.features });
  runs = createRuns({ paths, models, stores, services, agent, sessions });
  await registerHandlers({
    remote,
    paths,
    models,
    stores,
    extensions,
    services,
    agent,
    sessions,
    runs,
    captureMainFrame: () => mainWindow()?.webContents.mainFrame
  });
  scheduleMaintenance({ paths, models, extensions, sessions, shutdown });
}
