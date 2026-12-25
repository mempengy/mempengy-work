import { app } from 'electron';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAgent } from './boot/agent';
import { createExtensions, type Extensions } from './boot/extensions';
import { registerHandlers } from './boot/handlers';
import { browserAccess } from './boot/browser';
import { setBrowserAccess } from './window';
import { createModels, type Models } from './boot/models';
import type { SessionStore } from './sessions';
import { createRuns, createSessions, type Runs } from './boot/runs';
import { createServices } from './boot/services';
import { createStores } from './boot/stores';
import type { AppPaths } from './paths';
import { Shutdown } from './shutdown';
import { applyPendingClear } from './stored-data';

const shutdown = new Shutdown();

const CHORE_DELAY_MS = 1500;
const MODEL_REFRESH_MS = 60 * 60 * 1000;

/** Chores nothing waits for. */
function doChores(paths: AppPaths, models: Models, extensions: Extensions) {
  models.usageStore.prune();
  extensions.skillSources(null); // brings the shell's copy of the skills up to date before the first run needs it
  // Re-ask the connected providers what they offer, at most once an hour; an unreachable one keeps its stored list.
  const stamp = join(paths.config, 'models-refreshed-at');
  const last = existsSync(stamp) ? statSync(stamp).mtimeMs : 0;
  if (Date.now() - last > MODEL_REFRESH_MS) {
    void models.providers.refreshStoredModels().then(
      () => writeFileSync(stamp, ''),
      () => undefined
    );
  }
}

/** Everything the app is made of, built after the window is already loading. Handlers are registered last; until then the preload holds requests back. */
export async function boot(paths: AppPaths): Promise<void> {
  applyPendingClear(paths);
  const models = createModels(paths, shutdown);
  const stores = createStores(paths, models);
  const extensions = createExtensions(paths, models, shutdown);
  const services = createServices(models, shutdown);
  setBrowserAccess(browserAccess(models, stores, services));
  // oxlint-disable-next-line prefer-const -- the agent's callbacks name the run coordinator before it is made
  let runs: Runs | undefined;
  // oxlint-disable-next-line prefer-const -- the chat tools query live session state after sessions is made
  let sessions: SessionStore | undefined;
  const agent = createAgent({
    paths,
    models,
    stores,
    extensions,
    services,
    startRun: (id, text) => runs!.runs.start(id, text),
    stopRun: (id) => runs!.runs.stop(id),
    canWake: (id) => runs!.runs.canWake(id),
    sessionStatus: (id) => sessions?.statusOf(id) ?? null,
    shutdown
  });
  sessions = createSessions({ models, stores, extensions, agent: agent.agent, features: agent.features });
  runs = createRuns({ paths, models, stores, services, agent, sessions });
  registerHandlers({ paths, models, stores, extensions, services, agent, sessions, runs });
  // Chores run once the window has had time to paint, so they never delay it.
  setTimeout(() => doChores(paths, models, extensions), CHORE_DELAY_MS);
}

app.on('before-quit', () => shutdown.run());
