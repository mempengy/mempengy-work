// One user's agent and features, made from what it is given through narrow interfaces: a server or Desktop (`agent.ts`) and a user's own
// container (`container/runtime`) use the same. Nothing here, or imported from here, opens a database.
import type { BrowserWindow, WebContents } from 'electron';
import { join } from 'node:path';
import { CONTRIB_EVENT, type ContribEvent } from '@mempengy/shared/contrib';
import { theme } from '@mempengy/themes/active';
import type { ThreadCheckpointer } from '../agent/checkpointer';
import { modelInfo, profileFor } from '../agent/profiles';
import { AgentService } from '../agent/service';
import type { FeatureGitAuth, MainFeature } from '../contrib-host/types';
import { coreTools } from '../core-tools';
import type { Status } from '@mempengy/shared/transcript';
import { tryElectron } from '../ipc/electron-ui';
import type { AppPaths } from '../paths';
import type { Shutdown } from '../shutdown';
import { getEventHub, push } from '../push';
import { localAccessOf } from './local-access';
import type { Extensions } from './extensions';
import { createFeatureHost, type FeatureDatabases, type HostDeps } from '../contrib-host/host';
import type { Models } from './models';
import type { CoreData } from '../data/types';
import type { Services } from './services';
import type { Stores } from './stores';
import { scrubbedEnv } from '../sandbox';
import type { TextFiles } from '../json-file';
import type { OutputsPublisher } from '../outputs-sync';
import type { UnsavedWorkChecker } from '../unsaved-work';
import type { Workspace } from '../workspace';
import { ownerDirectory } from '../owned-stores';
import { threadSandbox } from '../thread-sandbox';
import { createFilesHereGuard, toolsThatNeedFilesHere } from '../agent/tools/files-here';
import type { ProvisionAccess } from '../agent/tools/provision-tools';
import type { RunLeases } from '../run-leases';

export type AgentModels = Pick<Models, 'threads' | 'transcripts' | 'settings' | 'providers' | 'sandbox'> & {
  appData: Omit<CoreData, 'artifacts' | 'attachments'>;
  leases?: RunLeases;
};

export type AgentServices = Pick<Services, 'jobs' | 'search' | 'networkApprovals'> & {
  git: {
    access(): ReturnType<Services['git']['access']> | undefined;
    featureAuth?: (ownerId: string) => FeatureGitAuth;
  };
};

export interface AgentState {
  workspace: Workspace;
  checkpointer: ThreadCheckpointer;
  publishedOutputs: Map<string, Map<string, string>>;
  /** The features' databases. Left out where their data is on another machine (`featureData`). */
  databases?: FeatureDatabases;
}

/** What is different about the machine the chats' files are on. */
export interface AgentComputers {
  /** Told once how to ask about a folder, before any chat is served. */
  wire(): void;
  /** Starting another computer, where the server can. */
  provisionAccess?: ProvisionAccess;
  /** Finds work that goes with the computer, for a chat on one whose files go when it stops. */
  unsavedWork(chatId: string): UnsavedWorkChecker | undefined;
  /** Stores what a chat leaves in its outputs folder, for the same chats. */
  outputs(chatId: string): OutputsPublisher | undefined;
}

export interface AgentPlatform {
  featureList?: readonly MainFeature[];
  windowOfSender?: (sender: unknown) => unknown;
  send?: (event: ContribEvent) => number;
  notifyWhenAway?: (title: () => string, body: string) => void;
  openExternal?: (url: string) => void;
  observeWindows?: (observers: readonly unknown[]) => void;
}

export interface AgentCoreParts {
  /** Whose agent this is. Everything here but `services`, `state` and the process halves of `models` and `stores` is theirs alone. */
  ownerId: string;
  state: AgentState;
  /** Every main feature of this app. The entry point decides the list; the core does not know the registry. */
  mainFeatures: readonly MainFeature[];
  paths: AppPaths;
  models: AgentModels;
  stores: Stores;
  extensions: Pick<Extensions, 'skills' | 'plugins' | 'mcp' | 'skillSources'>;
  services: AgentServices;
  computers: AgentComputers;
  /** Where the features' own small files are, when that is not this machine's disk. */
  featureFiles?: TextFiles;
  /** How a feature's working half reaches its data half when that is not in this process. */
  featureData?: HostDeps['dataClientOf'];
  /** The run coordinator is made after the agent service; these are only called during a run. */
  startRun: (threadId: string, text: string) => void;
  stopRun: (threadId: string) => void;
  canWake: (threadId: string) => boolean;
  sessionStatus: (threadId: string) => Status | null;
  /** Where what closing this user's agent and features has to stop is added. */
  shutdown: Shutdown;
  platform?: AgentPlatform;
}

/** How this process shows things to the person: what the entry point gave, or else Electron's ways where there is Electron. */
function resolvePlatform(ap: AgentPlatform | undefined) {
  const electron = tryElectron();
  const windowOfSender =
    ap?.windowOfSender ?? ((sender: unknown) => (electron ? (electron.BrowserWindow.fromWebContents(sender as WebContents) ?? undefined) : undefined));
  const send =
    ap?.send ??
    ((event: ContribEvent) => {
      const hub = getEventHub();
      if (hub) {
        return hub.broadcast(CONTRIB_EVENT, event);
      }

      if (!electron) {
        return 0;
      }

      return electron.BrowserWindow.getAllWindows().filter((window) => push(window.webContents, CONTRIB_EVENT, event)).length;
    });
  const notifyWhenAway =
    ap?.notifyWhenAway ??
    ((title: () => string, body: string) => {
      if (!electron) {
        return;
      }

      const win = electron.BrowserWindow.getFocusedWindow() ?? electron.BrowserWindow.getAllWindows()[0];
      if (win && !win.isFocused() && electron.Notification.isSupported()) {
        new electron.Notification({ title: title(), body }).show();
      }
    });
  const openExternal =
    ap?.openExternal ??
    ((url: string) => {
      if (electron && url.startsWith('https://')) {
        void electron.shell.openExternal(url);
      }
    });

  return { windowOfSender, send, notifyWhenAway, openExternal };
}

async function createFeatures(parts: AgentCoreParts, invalidateAgents: () => void) {
  const { paths, models, stores, services, extensions } = parts;
  const { threads, settings, sandbox } = models;
  const { windowOfSender, send, notifyWhenAway, openExternal } = resolvePlatform(parts.platform);
  const featureList = parts.platform?.featureList ?? parts.mainFeatures;
  const isHere = isFolderHereFor(parts);
  /** For what reads the folder on this machine by itself: nothing when it is elsewhere. */
  const rootHere = async (threadId: string) => {
    const root = await stores.rootOfThread(threadId);

    return root && isHere(root, threadId) ? root : null;
  };

  // Made before the agent service, which it is told to rebuild only when a run or a setting asks, long after both exist.
  const features: Awaited<ReturnType<typeof createFeatureHost>> = await createFeatureHost(featureList, {
    ownerId: parts.ownerId,
    databases: parts.state.databases,
    dataClientOf: parts.featureData,
    settingsDir: join(paths.config, 'contrib'),
    settingsFiles: parts.featureFiles,
    secretsOf: (feature) => settings.featureSecrets(feature),
    gitAuth: services.git.featureAuth?.(parts.ownerId),
    core: {
      appData: { ...models.appData, ...stores.files },
      threads,
      transcripts: models.transcripts,
      settings,
      artifacts: stores.artifacts,
      comments: stores.comments,
      frames: stores.frames,
      // The parts other features give are looked up when they are used: the host is made before them.
      actorOf: (threadId) => features.privileged.actorOf(threadId),
      claims: () => features.privileged.claiming,
      workspacesDir: ownerDirectory(paths.workspaces, parts.ownerId),
      notifyWhenAway,
      localAccess: localAccessOf(models, stores, services)
    },
    dataDir: join(paths.history, 'contrib'),
    cacheDir: join(paths.cache, 'contrib'),
    blobs: stores.rootBlobs,
    chat: (id) => {
      const cached = threads.cached(id);

      return cached ? { id: cached.id, mode: cached.mode, title: cached.title } : undefined;
    },
    resourceIdOf: (id) => threads.cachedResourceThreadId(id),
    runForChat: (id, work) => threads.runForChat(id, work),
    canSeeChat: (id) => threads.isVisibleToCaller(id),
    // A container that opens here must not take over what another server on this database is running.
    isRunningElsewhere: (id) => models.leases?.isHeldElsewhere(id) ?? Promise.resolve(false),
    rootOf: rootHere,
    isFolderHere: (folder) => stores.projects.isHere(folder),
    openRepository: (address) => stores.projects.openRepository(address),
    // Language servers and the like run where shell commands do, with no network.
    spawnIsolated: (cwd, command) => sandbox.spawn({ command, cwd, env: scrubbedEnv(), interactive: true }, cwd, { ...settings.sandbox, network: false }),
    astGrep: () => services.search.astGrep(),
    invalidateAgents,
    windowOfSender: windowOfSender as (sender: unknown) => BrowserWindow | undefined,
    send,
    skills: {
      list: (workspace) => extensions.skills.list(workspace),
      read: (id, workspace) => extensions.skills.read(id, workspace)
    },
    createChatModel: async (modelRef) => {
      const ref = modelRef || settings.public().activeModel;
      if (!ref) {
        throw new Error('No model is configured. Connect a provider in Settings first.');
      }

      return models.providers.resolveModel(ref);
    },
    openExternal,
    personaName: () => settings.public().profile.personaName?.trim() || theme.brand.persona
  });

  return features;
}

async function createTools(parts: AgentCoreParts, workspace: Workspace, invalidateAgents: () => void) {
  const { models, stores, services, extensions } = parts;
  const { threads, settings } = models;
  const ap = parts.platform;
  const features = await createFeatures(parts, invalidateAgents);

  stores.artifacts.people = features.privileged.people;
  stores.bus.enterChat = (threadId, work) => threads.runForChat(threadId, work);
  features.privileged.listen(stores.bus);
  if (ap?.observeWindows) {
    ap.observeWindows(features.windowObservers);
  }

  stores.projects.worktreeOf = features.privileged.workspaceOf;
  parts.computers.wire();
  parts.shutdown.add('features', () => features.dispose());
  const appTools = coreTools({
    settings,
    threads,
    transcripts: models.transcripts,
    sessionStatus: parts.sessionStatus,
    artifacts: stores.artifacts,
    comments: stores.comments,
    firstParty: features.privileged,
    networkApprovals: services.networkApprovals,
    workspace,
    rootOf: stores.rootOfThread,
    describeChat: (id) => features.privileged.describeChat(id) ?? features.describeChat(id),
    stopRun: parts.stopRun,
    canWake: parts.canWake,
    git: services.git.access(),
    provisioning: parts.computers.provisionAccess,
    extensions: { skills: extensions.skills, plugins: extensions.plugins, mcp: extensions.mcp }
  });

  return { features, appTools };
}

/** Whether a chat's folder is on this machine and its user's. A chat in a copy of the main folder made by the app (a worker's) has it here. */
function isFolderHereFor({ stores: { projects }, models: { threads } }: Pick<AgentCoreParts, 'stores' | 'models'>) {
  return (folder: string, chatId: string | undefined) =>
    projects.isHere(folder, (chatId && threads.cached(chatId)?.workspaceId) || '') ||
    (!!chatId && projects.computer.canFilesBeHere && projects.worktreeOf(threads.cachedResourceThreadId(chatId)) === folder);
}

export async function createAgent(parts: AgentCoreParts) {
  const { paths, models, stores, extensions, ownerId } = parts;
  const { threads, settings, providers } = models;
  const { workspace, checkpointer } = parts.state;
  await stores.projects.ready();
  const { skills, plugins, mcp } = extensions;
  const { features, appTools } = await createTools(parts, workspace, () => agent.invalidate());
  const contributedProfiles = parts.mainFeatures.flatMap((feature) => feature.profiles ?? []);
  const allowedCache = new Map<string, string[]>();
  const allowedCommands = (id: string | undefined) => {
    if (!id) {
      return [];
    }

    void stores.projects.allowedCommandsOf(id).then((list) => allowedCache.set(id, list));

    return allowedCache.get(id) ?? [];
  };

  const featureList = parts.platform?.featureList ?? parts.mainFeatures;
  const guardFilesHere = createFilesHereGuard(toolsThatNeedFilesHere(featureList.map((feature) => feature.manifest)), isFolderHereFor(parts));
  const agent: AgentService = new AgentService({
    leases: models.leases,
    extension: features.privileged.agentExtension,
    resolveModel: (id, variant) => providers.resolveModel(id, variant),
    helperModels: () => settings.public().helperModels,
    orchestrator: () => settings.orchestrator,
    tools: () => guardFilesHere([...appTools(), ...features.tools()]),
    profileFor: (model, window) => profileFor(modelInfo(model, window), contributedProfiles),
    checkpointer,
    spillDir: join(paths.history, 'spill'),
    contextOverrides: () => settings.contextLimits,
    contextLimit: (model) => providers.contextLimit(model),
    externalTools: () => mcp.tools(),
    holdExternalTools: () => mcp.hold(),
    personal: {
      instructions: () => settings.instructions,
      profile: () => settings.profile,
      aboutUser: () => features.privileged.agentExtension?.aboutUser?.() ?? '',
      skillSources: extensions.skillSources,
      userSkillsDir: skills.userDir,
      pluginsDir: plugins.installedRoot,
      builtinSkillsDir: skills.builtinDir
    },
    variantOf: (model) => settings.variantOf(model),
    seesImages: (model) => providers.seesImages(model),
    takesImagesInToolResults: (model) => providers.takesImagesInToolResults(model),
    networkApprovals: parts.services.networkApprovals,
    allowedCommands,
    isPlanning: (id) => !!threads.cached(id)?.plan,
    unsavedWork: (id) => parts.computers.unsavedWork(id),
    outputs: (id) => parts.computers.outputs(id),
    snapshots: stores.snapshots,
    files: workspace.files,
    context: workspace.context,
    diagnostics: { exec: workspace.exec, context: workspace.context, getSandboxSettings: threadSandbox(settings, threads) }
  });

  // Only sweep after loading the full set of live chats, and only against this user's: their features hold nothing of another's.
  await features.sweepOrphans(new Set(threads.cachedIds().filter((chatId) => threads.ownerOf(chatId) === ownerId)));

  return { agent, features, workspace };
}

export type Agent = Awaited<ReturnType<typeof createAgent>>;
