import { join } from 'node:path';
import { mainFeatures } from '../../../contrib/main';
import { CONTRIB_EVENT } from '../../shared/contrib';
import { SqliteSaver } from '../agent/checkpointer';
import { modelInfo, profileFor } from '../agent/profiles';
import { AgentService } from '../agent/service';
import { createFeatureHost } from '../contrib-host/host';
import { coreTools } from '../core-tools';
import type { AppPaths } from '../paths';
import { broadcast } from '../push';
import { copy } from '../../themes/active';
import { workerBrief } from '../workers/tools';
import { createComputer } from './computer';
import type { Extensions } from './extensions';
import type { Models } from './models';
import type { Services } from './services';
import type { Stores } from './stores';

export interface AgentParts {
  paths: AppPaths;
  models: Models;
  stores: Stores;
  extensions: Extensions;
  services: Services;
  /** The run coordinator is made after the agent service; these are only called during a run. */
  startRun: (threadId: string, text: string) => void;
  stopRun: (threadId: string) => void;
}

/** A worker is a code chat of its own, working in its worktree. It is started on its task straight away. */
function workerStarter({ models, stores, startRun }: AgentParts) {
  const { threads, settings } = models;

  return (parent: string, name: string, wt: { branch: string; path: string; baseCommit: string; deps: boolean }, task: string): string => {
    const parentThread = threads.get(parent);
    if (!parentThread) {
      throw new Error(copy.system.notifications.workerParentGone);
    }

    const child = threads.create(null, settings.activeModel, {
      title: copy.system.notifications.workerTitle(name),
      projectId: parentThread.projectId,
      parentId: parent,
      workspaceId: parentThread.workspaceId,
      mode: 'code',
      permission: parentThread.permission ?? settings.permissionMode
    });
    stores.workers.register({ threadId: child.id, parentThreadId: parent, name, branch: wt.branch, path: wt.path, baseCommit: wt.baseCommit });
    startRun(child.id, workerBrief(name, wt.branch, task, wt.deps));

    return child.id;
  };
}

function createTools(parts: AgentParts, invalidateAgents: () => void) {
  const { paths, models, stores, services } = parts;
  const { threads, settings, sandbox } = models;
  const computer = createComputer({ settings, threads }, stores.workers, parts.stopRun);
  stores.artifacts.people = stores.huddle.people;
  // Made before the agent service, which it is told to rebuild only when a run or a setting asks, long after both exist.
  const features = createFeatureHost(mainFeatures, {
    settingsDir: join(paths.config, 'contrib'),
    dataDir: join(paths.history, 'contrib'),
    chat: (id) => threads.get(id) ?? undefined,
    resourceIdOf: (id) => threads.resourceThreadId(id) ?? id,
    rootOf: stores.rootOfThread,
    invalidateAgents,
    send: (event) => broadcast(CONTRIB_EVENT, event)
  });
  const appTools = coreTools({
    settings,
    threads,
    sandbox,
    artifacts: stores.artifacts,
    comments: stores.comments,
    officeLive: services.officeLive,
    shown: stores.shown,
    memory: stores.memory,
    workers: stores.workers,
    huddle: stores.huddle,
    computer: computer.tools,
    networkApprovals: services.networkApprovals,
    search: services.search,
    lsp: services.lsp,
    jobs: services.jobs,
    rootOf: stores.rootOfThread,
    stopRun: parts.stopRun,
    startWorker: workerStarter(parts)
  });

  return { features, appTools, computerLock: computer.lock, computerAccess: computer.access };
}

export function createAgent(parts: AgentParts) {
  const { paths, models, stores, extensions } = parts;
  const { db, threads, settings, providers, sandbox } = models;
  const { skills, plugins, mcp } = extensions;
  const { features, appTools, computerLock, computerAccess } = createTools(parts, () => agent.invalidate());
  const contributedProfiles = mainFeatures.flatMap((feature) => feature.profiles ?? []);
  const agent: AgentService = new AgentService({
    callRefused: stores.huddle.callRefused,
    resolveModel: (id, variant) => providers.resolveModel(id, variant),
    helperModels: () => settings.public().helperModels,
    tools: () => [...appTools(), ...features.tools()],
    profileFor: (model, window) => profileFor(modelInfo(model, window), contributedProfiles),
    checkpointer: new SqliteSaver(db),
    spillDir: join(paths.history, 'spill'),
    contextOverrides: () => settings.contextLimits,
    contextLimit: (model) => providers.contextLimit(model),
    externalTools: () => mcp.tools(),
    personal: {
      instructions: () => settings.instructions,
      profile: () => settings.profile,
      memory: () => stores.memory.block(),
      skillSources: extensions.skillSources,
      userSkillsDir: skills.userDir,
      pluginsDir: plugins.installedRoot
    },
    variantOf: (model) => settings.variantOf(model),
    seesImages: (model) => providers.seesImages(model),
    takesImagesInToolResults: (model) => providers.takesImagesInToolResults(model),
    networkApprovals: parts.services.networkApprovals,
    computerAccess,
    allowedCommands: (id) => stores.projects.allowedCommandsOf(id),
    isPlanning: (id) => !!threads.get(id)?.plan,
    diagnostics: { sandboxManager: sandbox, getSandboxSettings: () => settings.sandbox }
  });

  return { agent, features, computerLock, computerAccess };
}

export type Agent = ReturnType<typeof createAgent>;
