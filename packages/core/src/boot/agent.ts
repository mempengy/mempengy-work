import type { BrowserWindow, WebContents } from 'electron';
import { join } from 'node:path';
import { CONTRIB_EVENT, type ContribEvent } from '@mempengy/shared/contrib';
import { theme } from '@mempengy/themes/active';
import { DatabaseSaver } from '../agent/checkpointer';
import { modelInfo, profileFor } from '../agent/profiles';
import { AgentService } from '../agent/service';
import { createFeatureHost } from '../contrib-host/host';
import type { MainFeature } from '../contrib-host/types';
import { coreTools } from '../core-tools';
import type { Status } from '@mempengy/shared/transcript';
import { tryElectron } from '../ipc/electron-ui';
import type { AppPaths } from '../paths';
import type { Shutdown } from '../shutdown';
import { getEventHub, push } from '../push';
import { localAccessOf } from './local-access';
import type { Extensions } from './extensions';
import type { Models } from './models';
import type { Services } from './services';
import type { Stores } from './stores';
import { scrubbedEnv } from '../sandbox';
import { createLocalWorkspace, routeWorkspace, type Workspace } from '../workspace';
import { currentOwnerId, LOCAL_OWNER_ID } from '../ownership';
import { currentChatId } from '../agent/file-stamps';
import { threadSandbox } from '../thread-sandbox';
import type { ThreadStore } from '../db';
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

  // Made before the agent service, which it is told to rebuild only when a run or a setting asks, long after both exist.
  const features = await createFeatureHost(featureList, {
    settingsDir: join(paths.config, 'contrib'),
    secretsOf: (feature) => settings.featureSecrets(feature),
    core: {
      db: models.appDb,
      threads,
      transcripts: models.transcripts,
      settings,
      artifacts: stores.artifacts,
      comments: stores.comments,
      frames: stores.frames,
      // The parts other features give are looked up when they are used: the host is made before them.
      actorOf: (threadId) => features.privileged.actorOf(threadId),
      claims: () => features.privileged.claiming,
      workspacesDir: paths.workspaces,
      notifyWhenAway,
      localAccess: localAccessOf(models, stores, services)
    },
    dataDir: join(paths.history, 'contrib'),
    cacheDir: join(paths.cache, 'contrib'),
    openDatabase: models.openFeature,
    blobs: stores.rootBlobs,
    chat: (id) => {
      const cached = threads.cached(id);

      return cached ? { id: cached.id, mode: cached.mode, title: cached.title } : undefined;
    },
    resourceIdOf: (id) => threads.cachedResourceThreadId(id),
    runForChat: (id, work) => threads.runForChat(id, work),
    canSeeChat: (id) => threads.isVisibleToCaller(id),
    rootOf: stores.rootOfThread,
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

/** What a workspace call says when no computer is attached and the server can start one. */
const NO_COMPUTER_MESSAGE = 'No computer is attached to this project. Call provision_compute, then try again.';

type ChatScopes = Pick<ThreadStore, 'cached'>;

/** The person and workspace a chat's computer is for. */
function scopeOfChat(threads: ChatScopes, chatId: string): { ownerId: string; workspaceId: string } | null {
  const chat = threads.cached(chatId);

  return chat ? { ownerId: chat.ownerId, workspaceId: chat.workspaceId ?? '' } : null;
}

/**
 * A Code chat exists to run commands, so its first workspace call starts the computer without asking the model, when the administrator
 * lets chats start one without asking. With `ask` the call fails and names the tool, so the person sees the question.
 */
async function attachForCodeChat(provisioning: ComputeProvisioning, threads: ChatScopes): Promise<boolean> {
  const chatId = currentChatId();
  const chat = chatId ? threads.cached(chatId) : null;
  if (!chat || chat.mode !== 'code' || !provisioning.isAvailable() || provisioning.policy !== 'always') {
    return false;
  }

  const result = await provisioning.provision({ ownerId: chat.ownerId, workspaceId: chat.workspaceId ?? '', startedBy: 'harness' });

  return result.status === 'ready';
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

export async function createAgent(parts: AgentParts) {
  const { paths, models, stores, services, extensions } = parts;
  const { appDb, threads, settings, providers, sandbox } = models;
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
    {
      hasLocalCompute: parts.hasLocalCompute,
      attach: () => attachForCodeChat(services.provisioning, threads),
      unavailableMessage: () => (services.provisioning.isAvailable() ? NO_COMPUTER_MESSAGE : undefined)
    }
  );
  await stores.projects.ready();
  await threads.hydrateCache();
  const checkpointer = await DatabaseSaver.open(appDb);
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
  const agent: AgentService = new AgentService({
    leases: models.leases,
    extension: features.privileged.agentExtension,
    resolveModel: (id, variant) => providers.resolveModel(id, variant),
    helperModels: () => settings.public().helperModels,
    orchestrator: () => settings.orchestrator,
    tools: () => [...appTools(), ...features.tools()],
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
    snapshots: stores.snapshots,
    files: workspace.files,
    context: workspace.context,
    diagnostics: { exec: workspace.exec, context: workspace.context, getSandboxSettings: threadSandbox(settings, threads) }
  });

  // Only sweep after loading the full set of live chats.
  await features.sweepOrphans(new Set(threads.cachedIds()));
  return { agent, features, workspace };
}

export type Agent = Awaited<ReturnType<typeof createAgent>>;
