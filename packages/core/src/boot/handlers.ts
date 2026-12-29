import type { WebFrameMain } from 'electron';
import { serveCapture } from '../capture';
import { createHandlers, createWindowHandlers, type WindowHandler } from '../ipc';
import type { RemoteAnswer } from '../ipc/remote-calls';
import { tryElectron } from '../ipc/electron-ui';
import type { AppPaths } from '../paths';
import { ProviderConnections } from '../provider-connections';
import { broadcast } from '../push';
import type { SessionStore } from '../sessions';
import { ThreadService } from '../thread-service';
import { DataTransfer } from '../transfer/service';
import { WorkspaceFiles } from '../workspace-files';
import { FileSearch } from '../file-search';
import type { Agent } from './agent';
import type { Extensions } from './extensions';
import type { Models } from './models';
import type { Runs } from './runs';
import type { Services } from './services';
import type { Stores } from './stores';
import type { RemoteManager } from '../remote/manager';
import { ComputerProjects } from '../computer-projects';

export interface HandlerParts {
  remote?: RemoteManager;
  paths: AppPaths;
  models: Models;
  stores: Stores;
  extensions: Extensions;
  services: Services;
  agent: Agent;
  sessions: SessionStore;
  runs: Runs;
  appVersion?: string;
  captureMainFrame?: () => WebFrameMain | undefined;
}

function createThreadService({ models, stores, services, agent: { agent, features }, sessions, runs }: HandlerParts) {
  const { threads, transcripts } = models;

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
    hooks: [...features.privileged.threadHooks, { onDeleted: features.threadDeleted, onFork: ({ from, to }) => features.threadForked(from, to) }]
  });
}

/** Browsing and cloning on the person's computer, starting one for them when the server can and none is connected. */
function createComputerProjects({ services, stores }: HandlerParts) {
  return new ComputerProjects({
    runtimes: services.runtimes,
    rootOf: (ownerId, workspaceId) => stores.projects.computer.rootOf(ownerId, workspaceId),
    ensureComputer: async (ownerId, workspaceId) => {
      const started = await services.provisioning.provision({ ownerId, workspaceId, startedBy: 'harness' });

      return started.status === 'ready' ? null : started.message;
    }
  });
}

async function buildIpcDeps(parts: HandlerParts) {
  const { paths, models, stores, extensions, services, sessions } = parts;
  const { settings, providers, providerAuth, appDb, threads, transcripts } = models;
  const { artifacts, comments, projects, attachments } = stores;
  const { agent, features, workspace } = parts.agent;
  const { runs, submission, commentAsks, tracker, snapshots } = parts.runs;
  const privilegedIpc = features.privileged.start({ artifacts, comments, runs, sessions, usage: models.appData.usage });
  const threadService = createThreadService(parts);
  // Chats that features ran for a conversation that was deleted before they were deleted with it.
  for (const id of await threads.orphanedAgentChats()) {
    await threadService.delete(id).catch(() => undefined);
  }

  const electron = tryElectron();
  const appVersion = parts.appVersion ?? (electron ? electron.app.getVersion() : '0.1.0');
  const connections = new ProviderConnections(settings, providers, providerAuth);
  const files = new WorkspaceFiles({ projects, snapshots, workspace, openFolder: () => projects.usableFolder(settings.workspace) });
  const fileSearch = new FileSearch({ projects, threads, search: workspace.search, panel: workspace.panel });
  const transfer = new DataTransfer({
    db: appDb,
    estimateDatabaseBytes: models.estimateDatabaseBytes,
    blobs: stores.rootBlobs,
    storageUsage: stores.storageUsage,
    threads,
    transcripts,
    artifacts,
    paths,
    appVersion,
    features: { exportData: features.exportData, importData: features.importData },
    onProgress: (progress) => broadcast('data:progress', progress)
  });

  const ipcDeps = {
    remote: parts.remote,
    settings,
    connections,
    files,
    fileSearch,
    transfer,
    providers,
    providerAuth,
    usage: models.appData.usage,
    runtimes: parts.services.runtimes,
    computerProjects: createComputerProjects(parts),
    gitCredentials: parts.services.git,
    threads,
    transcripts,
    artifacts,
    capture: electron
      ? serveCapture(
          parts.captureMainFrame ?? (() => (electron.BrowserWindow.getFocusedWindow() ?? electron.BrowserWindow.getAllWindows()[0])?.webContents.mainFrame),
          {
            windowId: features.privileged.workingWindowId,
            tabFrame: (tabId) => features.privileged.workingTabFrame(tabId) as WebFrameMain | undefined
          }
        )
      : { choose: () => undefined },
    comments,
    attachments,
    agent,
    mcp: extensions.mcp,
    skills: extensions.skills,
    plugins: extensions.plugins,
    jobs: services.jobs,
    projects,
    sessions,
    leases: models.leases,
    cluster: models.cluster,
    runs,
    submission,
    commentAsks,
    threadService,
    isNameTaken: features.privileged.isNameTaken,
    searchFeatures: features.search,
    tracker,
    git: workspace.git
  };

  return { ipcDeps, privilegedIpc, features };
}

/** How this user's handlers are joined to the app's: what it shares between users, and where it collects what they answer. */
export interface HandlerWiring {
  sinkFor?: Parameters<typeof createHandlers>[1];
  remoteAnswers?: RemoteAnswer[];
}

/** One user's handlers as Electron's `ipcMain` calls them. */
export async function createElectronHandlers(parts: HandlerParts, sinkFor: Parameters<typeof createWindowHandlers>[1]): Promise<Record<string, WindowHandler>> {
  const { ipcDeps, privilegedIpc, features } = await buildIpcDeps(parts);
  const map = createWindowHandlers(ipcDeps, sinkFor);
  features.registerIpc((channel, listener) => {
    map[channel] = listener;
  }, privilegedIpc);

  return map;
}

/** Returns all core + headless contrib handlers as a flat map keyed by channel name (for `mempengy-server`). */
export async function createHeadlessHandlers(
  parts: HandlerParts,
  { sinkFor, remoteAnswers }: HandlerWiring = {}
): Promise<Record<string, (senderId: string, ...args: unknown[]) => unknown>> {
  const { ipcDeps, privilegedIpc, features } = await buildIpcDeps(parts);
  const map: Record<string, (senderId: string, ...args: unknown[]) => unknown> = createHandlers({ ...ipcDeps, remoteAnswers }, sinkFor);
  features.registerIpc((channel, listener) => {
    map[channel] = (senderId, ...args) => listener({ sender: senderId }, ...args);
  }, privilegedIpc);

  return map;
}
