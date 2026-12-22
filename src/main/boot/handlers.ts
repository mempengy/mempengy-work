import { app, ipcMain } from 'electron';
import { registerIpc } from '../ipc';
import type { AppPaths } from '../paths';
import { ProviderConnections } from '../provider-connections';
import { broadcast } from '../push';
import type { SessionStore } from '../sessions';
import { ThreadService } from '../thread-service';
import { DataTransfer } from '../transfer/service';
import { getBrowser } from '../window';
import { WorkspaceFiles } from '../workspace-files';
import type { Agent } from './agent';
import type { Extensions } from './extensions';
import type { Models } from './models';
import type { Runs } from './runs';
import type { Services } from './services';
import type { Stores } from './stores';

export interface HandlerParts {
  paths: AppPaths;
  models: Models;
  stores: Stores;
  extensions: Extensions;
  services: Services;
  agent: Agent;
  sessions: SessionStore;
  runs: Runs;
}

function createThreadService({ models, stores, services, agent: { agent, features }, sessions, runs }: HandlerParts) {
  const { threads, transcripts } = models;
  const { workers, shown } = stores;

  return new ThreadService({
    threads,
    transcripts,
    sessions,
    agent,
    jobs: services.jobs,
    networkApprovals: services.networkApprovals,
    tracker: runs.tracker,
    projects: stores.projects,
    snapshots: runs.snapshots,
    artifacts: stores.artifacts,
    comments: stores.comments,
    closeBrowserTabs: (id) => getBrowser()?.closeThread(id),
    pruneShown: () =>
      shown.prune(
        (id) => !!threads.get(id),
        (id) => transcripts.mentions(id)
      ),
    hooks: [
      {
        ownedChats: (id) => workers.list(id).map((worker) => worker.threadId),
        // A worker's worktree is outside the database, so it is removed with its chat.
        onDelete: async (id) => {
          const worker = workers.get(id);
          if (worker && worker.status !== 'merged' && worker.status !== 'discarded') {
            await workers.remove(stores.rootOfThread(worker.parentThreadId) ?? '', worker, 'discarded');
          }
        }
      },
      stores.huddle.threadHooks,
      { onDeleted: features.threadDeleted, onFork: ({ from, to }) => features.threadForked(from, to) }
    ]
  });
}

/** Registers the window's handlers. */
export function registerHandlers(parts: HandlerParts) {
  const { paths, models, stores, extensions, services, sessions } = parts;
  const { settings, providers, providerAuth, db, threads, transcripts } = models;
  const { artifacts, comments, memory, projects, workers, attachments } = stores;
  const { agent, features } = parts.agent;
  const { runs, submission, tracker, snapshots } = parts.runs;
  const huddleIpc = stores.huddle.start({ artifacts, comments, runs, sessions, usage: models.usageStore });
  const threadService = createThreadService(parts);
  // Work logs of huddle experts whose conversation was deleted before their chats were deleted with it.
  void (async () => {
    for (const id of threads.orphanedMemberChats()) {
      await threadService.delete(id).catch(() => undefined);
    }
  })();

  const connections = new ProviderConnections(settings, providers, providerAuth);
  const files = new WorkspaceFiles({ projects, snapshots, openFolder: () => settings.workspace });
  const transfer = new DataTransfer({
    db,
    threads,
    transcripts,
    artifacts,
    memory,
    paths,
    appVersion: app.getVersion(),
    onProgress: (progress) => broadcast('data:progress', progress)
  });
  registerIpc(
    {
      settings,
      connections,
      files,
      transfer,
      providers,
      providerAuth,
      usage: models.usageStore,
      threads,
      transcripts,
      artifacts,
      officeLive: services.officeLive,
      comments,
      attachments,
      agent,
      mcp: extensions.mcp,
      skills: extensions.skills,
      plugins: extensions.plugins,
      memory,
      jobs: services.jobs,
      projects,
      sessions,
      runs,
      submission,
      threadService,
      workers,
      tracker,
      getBrowser
    },
    huddleIpc
  );
  features.registerIpc((channel, listener) => ipcMain.handle(channel, listener));
}
