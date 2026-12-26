import { join } from 'node:path';
import { mainFeatures } from '../../../contrib/main';
import { CONTRIB_EVENT, type ContribEvent } from '../../shared/contrib';
import { theme } from '../../themes/active';
import { SqliteSaver } from '../agent/checkpointer';
import { modelInfo, profileFor } from '../agent/profiles';
import { AgentService } from '../agent/service';
import { createFeatureHost } from '../contrib-host/host';
import type { MainFeature } from '../contrib-host/types';
import { coreTools } from '../core-tools';
import type { Status } from '../../shared/transcript';
import { tryElectron } from '../ipc/electron-ui';
import type { AppPaths } from '../paths';
import type { Shutdown } from '../shutdown';
import { getEventHub, push } from '../push';
import { localAccessOf } from './local-access';
import type { Extensions } from './extensions';
import type { Models } from './models';
import type { Services } from './services';
import type { Stores } from './stores';
import { wrapSqliteDatabase } from '../persistence';
import { scrubbedEnv } from '../sandbox';
import { threadSandbox } from '../thread-sandbox';

export interface AgentPlatform {
  featureList?: readonly MainFeature[];
  windowOfSender?: (sender: unknown) => unknown;
  send?: (event: ContribEvent) => number;
  notifyWhenAway?: (title: () => string, body: string) => void;
  openExternal?: (url: string) => void;
  observeWindows?: (observers: readonly unknown[]) => void;
}

export interface AgentParts {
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
  platform?: AgentPlatform;
}

function createTools(parts: AgentParts, invalidateAgents: () => void) {
  const { paths, models, stores, services, extensions } = parts;
  const { threads, settings, sandbox } = models;
  const electron = tryElectron();
  const ap = parts.platform;

  const featureList = ap?.featureList ?? mainFeatures;
  const windowOfSender =
    ap?.windowOfSender ??
    ((sender: unknown) => (electron ? electron.BrowserWindow.fromWebContents(sender as import('electron').WebContents) ?? undefined : undefined));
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
  const features = createFeatureHost(featureList, {
    settingsDir: join(paths.config, 'contrib'),
    secretsOf: (feature) => settings.featureSecrets(feature),
    core: {
      db: wrapSqliteDatabase(models.db),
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
    // Under history, so "Clear data" removes them, but apart from `contrib/`, which an export copies as plain files.
    databaseDir: join(paths.history, 'feature-databases'),
    chat: (id) => {
      const cached = threads.cached(id);

      return cached ? { id: cached.id, mode: cached.mode, title: cached.title } : undefined;
    },
    resourceIdOf: (id) => threads.cachedResourceThreadId(id),
    rootOf: stores.rootOfThread,
    // Language servers and the like run where shell commands do, with no network.
    spawnIsolated: (cwd, command) => sandbox.spawn({ command, cwd, env: scrubbedEnv(), interactive: true }, cwd, { ...settings.sandbox, network: false }),
    astGrep: () => services.search.astGrep(),
    invalidateAgents,
    windowOfSender: windowOfSender as (sender: unknown) => import('electron').BrowserWindow | undefined,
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
  features.privileged.listen(stores.bus);
  if (ap?.observeWindows) {
    ap.observeWindows(features.windowObservers);
  }
  stores.projects.worktreeOf = features.privileged.workspaceOf;
  // A crash between deleting a chat and a feature removing what it kept for it leaves rows behind: they go now.
  void features.sweepOrphans(new Set(threads.cachedIds()));
  parts.shutdown.add('features', () => features.dispose());
  const appTools = coreTools({
    settings,
    threads,
    transcripts: models.transcripts,
    sessionStatus: parts.sessionStatus,
    sandbox,
    artifacts: stores.artifacts,
    comments: stores.comments,
    firstParty: features.privileged,
    networkApprovals: services.networkApprovals,
    search: services.search,
    jobs: services.jobs,
    rootOf: stores.rootOfThread,
    describeChat: (id) => features.privileged.describeChat(id) ?? features.describeChat(id),
    stopRun: parts.stopRun,
    canWake: parts.canWake,
    extensions: { skills: extensions.skills, plugins: extensions.plugins, mcp: extensions.mcp }
  });

  return { features, appTools };
}

export function createAgent(parts: AgentParts) {
  const { paths, models, stores, extensions } = parts;
  const { db, threads, settings, providers, sandbox } = models;
  const { skills, plugins, mcp } = extensions;
  const { features, appTools } = createTools(parts, () => agent.invalidate());
  const contributedProfiles = mainFeatures.flatMap((feature) => feature.profiles ?? []);
  const allowedCache = new Map<string, string[]>();
  const allowedCommands = (id: string | undefined) => {
    if (!id) {
      return [];
    }

    void stores.projects.allowedCommandsOf(id).then((list) => allowedCache.set(id, list));

    return allowedCache.get(id) ?? [];
  };
  const agent: AgentService = new AgentService({
    extension: features.privileged.agentExtension,
    resolveModel: (id, variant) => providers.resolveModel(id, variant),
    helperModels: () => settings.public().helperModels,
    orchestrator: () => settings.orchestrator,
    tools: () => [...appTools(), ...features.tools()],
    profileFor: (model, window) => profileFor(modelInfo(model, window), contributedProfiles),
    checkpointer: new SqliteSaver(db),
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
    diagnostics: { sandboxManager: sandbox, getSandboxSettings: threadSandbox(settings, threads) }
  });

  return { agent, features };
}

export type Agent = ReturnType<typeof createAgent>;
