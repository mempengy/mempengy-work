import { app, globalShortcut } from 'electron';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAgent, type Agent } from './boot/agent';
import { createExtensions, type Extensions } from './boot/extensions';
import { registerHandlers } from './boot/handlers';
import { createModels, type Models } from './boot/models';
import { createRuns, createSessions, type Runs } from './boot/runs';
import { createServices, type Services } from './boot/services';
import { createStores } from './boot/stores';
import type { AppPaths } from './paths';
import { applyPendingClear } from './stored-data';

/** What quitting has to shut down, as far as startup got. */
const running: { models?: Models; extensions?: Extensions; services?: Services; agent?: Agent } = {};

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
  const models = createModels(paths);
  running.models = models;
  const stores = createStores(paths, models);
  const extensions = createExtensions(paths, models);
  running.extensions = extensions;
  const services = createServices(models);
  running.services = services;
  // oxlint-disable-next-line prefer-const -- the agent's callbacks name the run coordinator before it is made
  let runs: Runs | undefined;
  const agent = createAgent({
    paths,
    models,
    stores,
    extensions,
    services,
    startRun: (id, text) => runs!.runs.start(id, text),
    stopRun: (id) => runs!.runs.stop(id)
  });
  running.agent = agent;
  const sessions = createSessions({ models, stores, extensions, agent: agent.agent });
  runs = createRuns({ paths, models, stores, services, agent, sessions });
  registerHandlers({ paths, models, stores, extensions, services, agent, sessions, runs });
  // Chores run once the window has had time to paint, so they never delay it.
  setTimeout(() => doChores(paths, models, extensions), CHORE_DELAY_MS);
}

app.on('before-quit', () => {
  const { models, extensions, services, agent } = running;
  models?.providerAuth.cancel();
  globalShortcut.unregisterAll();
  services?.jobs.killAll();
  services?.lsp.dispose();
  services?.codegraph.dispose();
  void models?.sandbox.dispose();
  agent?.features.dispose();
  models?.threads.close();
  void extensions?.mcp.close();
  extensions?.plugins.dispose();
});
