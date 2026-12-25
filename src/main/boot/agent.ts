import { BrowserWindow, shell, type WebContents } from 'electron';
import { join } from 'node:path';
import { mainFeatures } from '../../../contrib/main';
import { CONTRIB_EVENT } from '../../shared/contrib';
import { theme } from '../../themes/active';
import { SqliteSaver } from '../agent/checkpointer';
import { modelInfo, profileFor } from '../agent/profiles';
import { AgentService } from '../agent/service';
import { createFeatureHost } from '../contrib-host/host';
import { coreTools } from '../core-tools';
import type { Status } from '../../shared/transcript';
import type { AppPaths } from '../paths';
import type { Shutdown } from '../shutdown';
import { push } from '../push';
import { appWindows } from '../window';
import { windowEvents } from '../window-observers';
import { localAccessOf } from './local-access';
import type { Extensions } from './extensions';
import type { Models } from './models';
import type { Services } from './services';
import { notifyWhenAway } from '../notify';
import type { Stores } from './stores';
import { scrubbedEnv } from '../sandbox';
import { threadSandbox } from '../thread-sandbox';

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
}

function createTools(parts: AgentParts, invalidateAgents: () => void) {
  const { paths, models, stores, services, extensions } = parts;
  const { threads, settings, sandbox } = models;
  // Made before the agent service, which it is told to rebuild only when a run or a setting asks, long after both exist.
  const features = createFeatureHost(mainFeatures, {
    settingsDir: join(paths.config, 'contrib'),
    secretsOf: (feature) => settings.featureSecrets(feature),
    core: {
      db: models.db,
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
    chat: (id) => threads.get(id) ?? undefined,
    resourceIdOf: (id) => threads.resourceThreadId(id) ?? id,
    rootOf: stores.rootOfThread,
    // Language servers and the like run where shell commands do, with no network.
    spawnIsolated: (cwd, command) => sandbox.spawn({ command, cwd, env: scrubbedEnv(), interactive: true }, cwd, { ...settings.sandbox, network: false }),
    astGrep: () => services.search.astGrep(),
    invalidateAgents,
    windowOfSender: (sender) => BrowserWindow.fromWebContents(sender as WebContents) ?? undefined,
    send: (event) => appWindows().filter((window) => push(window.webContents, CONTRIB_EVENT, event)).length,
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
    openExternal: (url) => {
      if (url.startsWith('https://')) {
        void shell.openExternal(url);
      }
    },
    personaName: () => settings.public().profile.personaName?.trim() || theme.brand.persona
  });
  stores.artifacts.people = features.privileged.people;
  features.privileged.listen(stores.bus);
  features.windowObservers.forEach((observer) => windowEvents.observe(observer, appWindows()));
  stores.projects.worktreeOf = features.privileged.workspaceOf;
  // A crash between deleting a chat and a feature removing what it kept for it leaves rows behind: they go now.
  void features.sweepOrphans(new Set(threads.allIds()));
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
    allowedCommands: (id) => stores.projects.allowedCommandsOf(id),
    isPlanning: (id) => !!threads.get(id)?.plan,
    snapshots: stores.snapshots,
    diagnostics: { sandboxManager: sandbox, getSandboxSettings: threadSandbox(settings, threads) }
  });

  return { agent, features };
}

export type Agent = ReturnType<typeof createAgent>;
