import { app, ipcMain } from 'electron';
import { serveCapture } from '../capture';
import { registerIpc } from '../ipc';
import type { AppPaths } from '../paths';
import { ProviderConnections } from '../provider-connections';
import { broadcast } from '../push';
import type { SessionStore } from '../sessions';
import { ThreadService } from '../thread-service';
import { DataTransfer } from '../transfer/service';
import { getBrowser, mainWindow } from '../window';
import { WorkspaceFiles } from '../workspace-files';
import { FileSearch } from '../file-search';
import type { Agent } from './agent';
import type { Extensions } from './extensions';
import type { Models } from './models';
import type { Runs } from './runs';
import type { Services } from './services';
import type { Stores } from './stores';
import { workerThreadHooks } from './workers';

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
  const { shown } = stores;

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
      workerThreadHooks(stores),
      ...stores.firstParty.threadHooks,
      { onDeleted: features.threadDeleted, onFork: ({ from, to }) => features.threadForked(from, to) }
    ]
  });
}

/** Registers the window's handlers. */
export function registerHandlers(parts: HandlerParts) {
  const { paths, models, stores, extensions, services, sessions } = parts;
  const { settings, providers, providerAuth, db, threads, transcripts } = models;
  const { artifacts, comments, memory, projects, workers, attachments } = stores;
  const { agent, features, computerView } = parts.agent;
  const { runs, submission, commentAsks, tracker, snapshots } = parts.runs;
  const featureHandlers = stores.firstParty.start({ artifacts, comments, runs, sessions, usage: models.usageStore });
  const threadService = createThreadService(parts);
  // Work logs of huddle experts whose conversation was deleted before their chats were deleted with it.
  void (async () => {
    for (const id of threads.orphanedMemberChats()) {
      await threadService.delete(id).catch(() => undefined);
    }
  })();

  const connections = new ProviderConnections(settings, providers, providerAuth);
  const files = new WorkspaceFiles({ projects, snapshots, openFolder: () => settings.workspace });
  const fileSearch = new FileSearch({ projects, threads, search: services.search });
  const transfer = new DataTransfer({
    db,
    threads,
    transcripts,
    artifacts,
    memory,
    paths,
    appVersion: app.getVersion(),
    features: { exportData: features.exportData, importData: features.importData },
    onProgress: (progress) => broadcast('data:progress', progress)
  });
  registerIpc(
    {
      settings,
      connections,
      files,
      fileSearch,
      transfer,
      providers,
      providerAuth,
      usage: models.usageStore,
      threads,
      transcripts,
      artifacts,
      officeLive: services.officeLive,
      computerView,
      capture: serveCapture(() => mainWindow()?.webContents.mainFrame, {
        windowId: () => computerView.session()?.window?.windowId,
        tabFrame: (tabId) => getBrowser()?.workingFrame(tabId)
      }),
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
      commentAsks,
      threadService,
      isReservedName: stores.firstParty.isReservedName,
      workers,
      tracker,
      getBrowser
    },
    featureHandlers
  );
  features.registerIpc((channel, listener) => ipcMain.handle(channel, listener));
}
