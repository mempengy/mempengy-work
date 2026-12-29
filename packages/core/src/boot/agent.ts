// The agent of a server or of Desktop: what `agent-core.ts` is given there.
import { readEveryChat } from '../data/database/control-plane';
import { DatabaseSaver } from '../agent/checkpointer';
import { currentChatId } from '../agent/file-stamps';
import type { ProvisionAccess } from '../agent/tools/provision-tools';
import { createFeatureDatabases, registerFeatureStatics } from '../contrib-host/host';
import type { MainFeature } from '../contrib-host/types';
import { currentOwnerId, LOCAL_OWNER_ID } from '../ownership';
import type { ComputeProvisioning } from '../provisioning/service';
import type { Shutdown } from '../shutdown';
import { createLocalWorkspace, routeWorkspace } from '../workspace';
import { createAgent as createAgentCore, type AgentCoreParts, type AgentState } from './agent-core';
import { createCodeAttach } from './code-attach';
import type { ProcessModels } from './models';
import type { Services } from './services';
import type { Stores } from './stores';
import { outputsOf, scopeOfChat, unsavedWorkOf, type ChatScopes } from './temporary-chats';

export type { AgentPlatform, AgentState } from './agent-core';

export type AgentParts = Omit<AgentCoreParts, 'computers' | 'featureData' | 'models' | 'services'> & {
  models: AgentCoreParts['models'] & Pick<ProcessModels, 'appDb'>;
  services: Services;
  /** False on a server that only coordinates: its users' commands run on computers they have joined, never on this machine. Default true. */
  hasLocalCompute?: boolean;
};

export async function createAgent(parts: AgentParts) {
  const { models, stores, services } = parts;
  const { threads } = models;
  const { workspace, publishedOutputs } = parts.state;

  return createAgentCore({
    ...parts,
    computers: {
      wire: () => wireComputerFolders(parts),
      provisionAccess: provisionAccessOf(services.provisioning, threads),
      unsavedWork: (id) => unsavedWorkOf(id, { threads, services, workspace }),
      outputs: (id) => outputsOf(id, { threads, services, workspace, artifacts: stores.artifacts, seen: publishedOutputs })
    }
  });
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
): Promise<AgentState> {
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

export type Agent = Awaited<ReturnType<typeof createAgent>>;
