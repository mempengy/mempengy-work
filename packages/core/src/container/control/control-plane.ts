// The control plane's side of containers, put together: leases, the event connections, data operations, the gateway and the git
// address. A server mounts `routes` and runs `sweep` every few seconds.
import type { Cluster } from '../../cluster';
import type { FeatureDatabases } from '../../contrib-host/feature-databases';
import type { MainFeature } from '../../contrib-host/types';
import { createDatabaseData, createDatabaseFiles } from '../../data/database';
import type { OperationReader } from '../../data/dispatcher';
import type { CoreData } from '../../data/types';
import type { AppDb } from '../../domains';
import type { GitCredentials } from '../../git-credentials';
import type { GitApprovals } from '../../git-egress/approvals';
import type { EgressPolicy } from '../../git-egress/egress';
import { runAsOwner } from '../../ownership';
import type { ComputeProvisioner } from '../../provisioning/types';
import type { Cipher } from '../../settings';
import type { BlobStore } from '../../storage';
import type { NoticeTopic } from '../protocol';
import { UserArchives } from './archives';
import { CONTAINER_OPERATIONS } from '../operations';
import { createContainerData } from './container-data';
import { UserDocuments } from './documents';
import { createGateway } from './gateway';
import { createSecretSource, type GatewaySecretParts } from './gateway-secrets';
import { createGitAddress, type GitAddressParts } from './git';
import { ContainerRoutes } from './http';
import { ContainerHub, type ContainerHubParts } from './hub';
import { ContainerLeases, type ServerAddress } from './leases';
import type { AddressPolicy } from './network';
import { containerOperationSet, readerOf } from './operation-set';
import { recoverCutOffRuns } from './recovery';
import { SavedWorkStore } from './saved-work';
import { openFeatureData } from './user-data';
import { createContainerOperations } from './writes';

/** A container that has lost its server and has nothing to do exits after this. */
const ORPHAN_EXIT_MS = 5 * 60_000;

export interface ControlPlaneParts {
  appDb: AppDb;
  features: readonly MainFeature[];
  featureDatabases: FeatureDatabases;
  /** Where every user's files are, narrowed to whoever is asking and counted against their limit. */
  rootBlobs: BlobStore;
  cipher: Cipher;
  provisioner: ComputeProvisioner;
  server: ServerAddress;
  cluster?: Cluster;
  sendToWindows: ContainerHubParts['sendToWindows'];
  addresses: AddressPolicy;
  gitCredentials: GitCredentials;
  gitApprovals: GitApprovals;
  gitPolicy?: EgressPolicy;
  gitUpstreamOf?: GitAddressParts['upstreamOf'];
  /** Lent Desktop keys, managed models and renewing sign-ins, where the server has them. */
  secrets?: Pick<GatewaySecretParts, 'lentKey' | 'managed' | 'refresh'>;
}

/** The public hosts anyone may clone from, and those the user keeps a credential for, within what the server allows. */
async function gitHostsOf({ gitCredentials, gitPolicy }: Pick<ControlPlaneParts, 'gitCredentials' | 'gitPolicy'>, ownerId: string): Promise<string[]> {
  const hosts = new Set(['github.com', 'gitlab.com', ...(await gitCredentials.hostsOf(ownerId))]);
  const allowed = gitPolicy?.allowedHosts ?? [];

  return [...hosts].filter((host) => !allowed.length || allowed.includes(host));
}

export function createContainerControlPlane(parts: ControlPlaneParts) {
  const { appDb, features, featureDatabases, rootBlobs, cipher, server, addresses } = parts;
  const stores = createDatabaseData(appDb);
  const core: CoreData = {
    ...stores,
    ...createDatabaseFiles(appDb, { artifacts: rootBlobs.scope('blobs'), attachments: rootBlobs.scope('attachments') })
  };
  const ownsChat = (ownerId: string, chatId: string) => runAsOwner(ownerId, async () => !!(await stores.threads.get(chatId)));

  const leases = new ContainerLeases(appDb, {
    orphanExitMs: ORPHAN_EXIT_MS,
    recover: async (ownerId) => void (await runAsOwner(ownerId, () => recoverCutOffRuns(appDb, stores, ownerId)))
  });
  const hub = new ContainerHub({
    leases,
    server,
    provisioner: parts.provisioner,
    cluster: parts.cluster,
    sendToWindows: parts.sendToWindows
  });

  const documents = new UserDocuments(appDb, (ownerId, names) => {
    const topics = new Set<NoticeTopic>(names.map((name) => (name.startsWith('mcp') ? 'connectors' : 'settings')));
    topics.forEach((topic) => hub.notify(ownerId, topic));
  });
  const archives = new UserArchives(appDb, rootBlobs.scope('archives'), (ownerId) => hub.notify(ownerId, 'extensions'));
  const savedWork = new SavedWorkStore(appDb, rootBlobs.scope('saved-work'), async (projectId) => !!(await stores.projects.get(projectId)));

  const own = {
    table: CONTAINER_OPERATIONS,
    implementation: createContainerData({ documents, archives, savedWork, cipher, gitHosts: (ownerId) => gitHostsOf(parts, ownerId) })
  };
  const readers = new Map<string, Promise<OperationReader>>();
  const readerFor = (ownerId: string) => {
    let reader = readers.get(ownerId);
    if (!reader) {
      reader = openFeatureData({ features, databases: featureDatabases, rootBlobs }, ownerId).then((opened) =>
        readerOf(containerOperationSet(core, opened, own))
      );
      // A failed opening is tried again at the next request.
      reader.catch(() => readers.delete(ownerId));
      readers.set(ownerId, reader);
    }

    return reader;
  };

  const gateway = createGateway({
    addresses,
    secretOf: createSecretSource({
      documents,
      cipher,
      features,
      ownsChat,
      recordUsage: (ownerId, call) => runAsOwner(ownerId, () => stores.usage.record(call)),
      ...parts.secrets
    })
  });
  const git = createGitAddress({
    credentials: parts.gitCredentials,
    approvals: parts.gitApprovals,
    policy: parts.gitPolicy,
    upstreamOf: parts.gitUpstreamOf,
    addresses,
    runningChats: (ownerId) => hub.runningChats(ownerId),
    ownsChat
  });
  const routes = new ContainerRoutes({
    leases,
    operations: createContainerOperations({ appDb, leases, readerFor }),
    gateway,
    git,
    archives,
    savedWork,
    hub
  });

  return { leases, hub, routes, documents, archives, savedWork, stores, core };
}

export type ContainerControlPlane = ReturnType<typeof createContainerControlPlane>;
