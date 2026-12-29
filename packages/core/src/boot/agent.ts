import { readEveryChat } from '../data/database/control-plane';
import type { BrowserWindow, WebContents } from 'electron';
import { join } from 'node:path';
import { CONTRIB_EVENT, type ContribEvent } from '@mempengy/shared/contrib';
import { theme } from '@mempengy/themes/active';
import { DatabaseSaver } from '../agent/checkpointer';
import { modelInfo, profileFor } from '../agent/profiles';
import { AgentService } from '../agent/service';
import type { MainFeature } from '../contrib-host/types';
import { coreTools } from '../core-tools';
import type { Status } from '@mempengy/shared/transcript';
import { tryElectron } from '../ipc/electron-ui';
import type { AppPaths } from '../paths';
import type { Shutdown } from '../shutdown';
import { getEventHub, push } from '../push';
import { createCodeAttach } from './code-attach';
import { localAccessOf } from './local-access';
import type { Extensions } from './extensions';
import { createFeatureDatabases, createFeatureHost, registerFeatureStatics } from '../contrib-host/host';
import type { Models, ProcessModels } from './models';
import type { Services } from './services';
import type { Stores } from './stores';
import { scrubbedEnv } from '../sandbox';
import { outputsOf, scopeOfChat, unsavedWorkOf, type ChatScopes } from './temporary-chats';
import { createLocalWorkspace, routeWorkspace, type Workspace } from '../workspace';
import { ownerDirectory } from '../owned-stores';
import { currentOwnerId, LOCAL_OWNER_ID } from '../ownership';
import { currentChatId } from '../agent/file-stamps';
import { threadSandbox } from '../thread-sandbox';
import { createFilesHereGuard, toolsThatNeedFilesHere } from '../agent/tools/files-here';
import type { ProvisionAccess } from '../agent/tools/provision-tools';
import type { ComputeProvisioning } from '../provisioning/service';

export interface AgentPlatform {
  featureList?: readonly MainFeature[];
  windowOfSender?: (sender: unknown) => unknown;
  send?: (event: ContribEvent) => number;
  notifyWhenAway?: (title: () => string, body: string) => void;
  openExternal?: (url: string) => void;
  observeWindows?: (observers: readonly unknown[]) => void;
}

export interface AgentParts {
  /** Whose agent this is. Everything here but `services`, `state` and the process halves of `models` and `stores` is theirs alone. */
  ownerId: string;
  state: AgentState;
  /** Every main feature of this app. The entry point decides the list; the core does not know the registry. */
  mainFeatures: readonly MainFeature[];
  paths: AppPaths;
  models: Models;
  stores: Stores;
  extensions: Extensions;
  services: Services;
  /** The run coordinator is made after the agent service; these are only called during a run. */
  startRun: (threadId: string, text: string) => void;
  stopRun: (threadId: string) => void;
  canWake: (threadId: string) => boolean;
  sessionStatus: (threadId: string) => Status | null;
  /** Where what closing this user's agent and features has to stop is added. */
  shutdown: Shutdown;
  /** False on a server that only coordinates: its users' commands run on computers they have joined, never on this machine. Default true. */
  hasLocalCompute?: boolean;
  platform?: AgentPlatform;
}

async function createTools(parts: AgentParts, workspace: Workspace, invalidateAgents: () => void) {
  const { paths, models, stores, services, extensions } = parts;
  const { threads, settings, sandbox } = models;
  const electron = tryElectron();
  const ap = parts.platform;

  const featureList = ap?.featureList ?? parts.mainFeatures;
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

  const isHere = isFolderHereFor(parts);
  /** For what reads the folder on this machine by itself: nothing when it is elsewhere. */
  const rootHere = async (threadId: string) => {
    const root = await stores.rootOfThread(threadId);

    return root && isHere(root, threadId) ? root : null;
  };

  // Made before the agent service, which it is told to rebuild only when a run or a setting asks, long after both exist.
  const features = await createFeatureHost(featureList, {
    ownerId: parts.ownerId,
    databases: parts.state.databases,
    settingsDir: join(paths.config, 'contrib'),
    secretsOf: (feature) => settings.featureSecrets(feature),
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
    isRunningElsewhere: (id) => models.leases.isHeldElsewhere(id),
    rootOf: rootHere,
    isFolderHere: (folder) => stores.projects.isHere(folder),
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
  stores.artifacts.people = features.privileged.people;
  stores.bus.enterChat = (threadId, work) => threads.runForChat(threadId, work);
  features.privileged.listen(stores.bus);
  if (ap?.observeWindows) {
    ap.observeWindows(features.windowObservers);
  }
  stores.projects.worktreeOf = features.privileged.workspaceOf;
  wireComputerFolders(parts);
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
    ...serverAccess(services, threads),
    extensions: { skills: extensions.skills, plugins: extensions.plugins, mcp: extensions.mcp }
  });

  return { features, appTools };
}

/** Whether a chat's folder is on this machine and its user's. A chat in a copy of the main folder made by the app (a worker's) has it here. */
function isFolderHereFor({ stores: { projects }, models: { threads } }: Pick<AgentParts, 'stores' | 'models'>) {
  return (folder: string, chatId: string | undefined) =>
    projects.isHere(folder, (chatId && threads.cached(chatId)?.workspaceId) || '') ||
    (!!chatId && projects.computer.canFilesBeHere && projects.worktreeOf(threads.cachedResourceThreadId(chatId)) === folder);
}

/** What the server lets tools use: the person's git credentials, and starting a computer. */
function serverAccess(services: Services, threads: ChatScopes) {
  return { git: services.git.access(), provisioning: provisionAccessOf(services.provisioning, threads) };
}

function provisionAccessOf(provisioning: ComputeProvisioning, threads: ChatScopes): ProvisionAccess {
  return {
    isAvailable: () => provisioning.isAvailable(),
    profiles: () => provisioning.profiles(),
    scopeOf: (chatId) => scopeOfChat(threads, chatId),
    provision: (request) => provisioning.provision({ ...request, startedBy: 'model' })
  };
}

/**
 * Where a person's computer keeps their projects, and how to ask it about a folder. A server that runs no commands itself assumes the
 * folder it started computers with, until a computer says its own.
 */
function wireComputerFolders({ stores, services, hasLocalCompute }: AgentParts) {
  stores.projects.computer.canFilesBeHere = hasLocalCompute !== false;
  stores.projects.computer.rootOf = (ownerId, workspaceId) =>
    services.runtimes.workspaceRootFor(ownerId, workspaceId) ?? (hasLocalCompute === false ? services.provisioning.workspaceRootFor(ownerId) : undefined);
  stores.projects.computer.folderExistsOn = async (ownerId, workspaceId, path) => {
    const computer = services.runtimes.runtimeFor(ownerId, workspaceId);
    if (!computer?.isConnected) {
      return undefined;
    }

    return computer.workspace.panel.stat(path).then(
      (found) => found?.isDirectory === true,
      () => undefined
    );
  };
}

/**
 * What every user's agent works on: the machine or their computer, the saved graph state, the chat cache and the feature databases.
 * None of it holds anything of a user's but by chat or owner, so there is one for the process.
 */
export async function openAgentState(
  {
    models,
    stores,
    services,
    features,
    hasLocalCompute
  }: {
    models: ProcessModels;
    stores: Pick<Stores, 'snapshots'>;
    services: Services;
    features: readonly MainFeature[];
    hasLocalCompute?: boolean;
  },
  shutdown: Shutdown
) {
  const { appDb, threads, sandbox } = models;
  // What each chat's output files were when they were last stored, so the same file is not stored again at the end of every turn.
  const publishedOutputs = new Map<string, Map<string, string>>();
  const local = createLocalWorkspace({ sandbox, jobs: services.jobs, search: services.search, snapshots: stores.snapshots });
  // A user whose compute runtime has dialed in is served by it; everyone else by this machine.
  await services.runtimes.load();
  const workspace = routeWorkspace(
    local,
    () => {
      const chat = threads.cached(currentChatId());
      const ownerId = currentOwnerId() === LOCAL_OWNER_ID && chat ? chat.ownerId : currentOwnerId();

      return services.runtimes.runtimeFor(ownerId, chat?.workspaceId ?? '')?.workspace;
    },
    { hasLocalCompute, ...createCodeAttach(services.provisioning, threads) }
  );
  threads.prime(await readEveryChat(appDb));
  const checkpointer = new DatabaseSaver(models.appData.checkpoints);
  // Their engines and part rules are code with no state, and each database is migrated once: both are every user's.
  registerFeatureStatics(features);
  const databases = createFeatureDatabases(models.openFeature);
  shutdown.add('feature databases', () => databases.close());

  return { workspace, checkpointer, publishedOutputs, databases };
}

export type AgentState = Awaited<ReturnType<typeof openAgentState>>;

export async function createAgent(parts: AgentParts) {
  const { paths, models, stores, services, extensions, ownerId } = parts;
  const { threads, settings, providers } = models;
  const { workspace, checkpointer, publishedOutputs } = parts.state;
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
    unsavedWork: (id) => unsavedWorkOf(id, { threads, services, workspace }),
    outputs: (id) => outputsOf(id, { threads, services, workspace, artifacts: stores.artifacts, seen: publishedOutputs }),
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
