// The agent of Desktop: what `agent-core.ts` is given there.
import { readEveryChat } from '../data/database/control-plane';
import { DatabaseSaver } from '../agent/checkpointer';
import { createFeatureDatabases, registerFeatureStatics } from '../contrib-host/host';
import type { MainFeature } from '../contrib-host/types';
import type { Shutdown } from '../shutdown';
import { createLocalWorkspace } from '../workspace';
import { createAgent as createAgentCore, type AgentCoreParts, type AgentState } from './agent-core';
import type { ProcessModels } from './models';
import type { Services } from './services';
import type { Stores } from './stores';

export type { AgentPlatform, AgentState } from './agent-core';

export type AgentParts = Omit<AgentCoreParts, 'computers' | 'featureData' | 'models' | 'services'> & {
  models: AgentCoreParts['models'] & Pick<ProcessModels, 'appDb'>;
  services: Services;
};

export async function createAgent(parts: AgentParts) {
  return createAgentCore({ ...parts, computers: { wire: () => undefined, unsavedWork: () => undefined, outputs: () => undefined } });
}

/**
 * What the agent works on: the local machine, the saved graph state, the chat cache and the feature databases.
 */
export async function openAgentState(
  {
    models,
    stores,
    services,
    features
  }: {
    models: ProcessModels;
    stores: Pick<Stores, 'snapshots'>;
    services: Services;
    features: readonly MainFeature[];
  },
  shutdown: Shutdown
): Promise<AgentState> {
  const { appDb, threads, sandbox } = models;
  const publishedOutputs = new Map<string, Map<string, string>>();
  const workspace = createLocalWorkspace({ sandbox, jobs: services.jobs, search: services.search, snapshots: stores.snapshots });
  threads.prime(await readEveryChat(appDb));
  const checkpointer = new DatabaseSaver(models.appData.checkpoints);
  registerFeatureStatics(features);
  const databases = createFeatureDatabases(models.openFeature);
  shutdown.add('feature databases', () => databases.close());

  return { workspace, checkpointer, publishedOutputs, databases };
}

export type Agent = Awaited<ReturnType<typeof createAgent>>;
