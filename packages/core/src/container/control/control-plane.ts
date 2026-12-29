// The control plane's side of containers, put together: leases, the event connections, data operations, the gateway and the git
// address. A server mounts `routes` and runs `sweep` every few seconds.
import { routingOf } from '@mempengy/shared/place-rpc';
import type { ProcessStores } from '../../boot/stores';
import type { Cluster } from '../../cluster';
import type { FeatureDatabases } from '../../contrib-host/feature-databases';
import type { MainFeature } from '../../contrib-host/types';
import { createDatabaseData, createDatabaseFiles, type DatabaseData } from '../../data/database';
import type { OperationReader } from '../../data/dispatcher';
import type { CoreData } from '../../data/types';
import type { AppDb } from '../../domains';
import type { GitCredentials } from '../../git-credentials';
import type { GitApprovals } from '../../git-egress/approvals';
import { DEFAULT_EGRESS_POLICY, type EgressPolicy } from '../../git-egress/egress';
import { runAsOwner } from '../../ownership';
import type { ComputeProvisioner } from '../../provisioning/types';
import type { Cipher } from '../../settings';
import type { BlobStore } from '../../storage';
import type { NoticeTopic } from '../protocol';
import { UserArchives } from './archives';
import { CONTAINER_OPERATIONS } from '../operations';
import { createContainerData } from './container-data';
import { UserDocuments } from './documents';
import { createGateway, type GatewayParts } from './gateway';
import { createSecretSource, type GatewaySecretParts } from './gateway-secrets';
import { createGitAddress, type GitAddressParts } from './git';
import { GitApprovalRequests } from './git-approvals';
import { ContainerRoutes } from './http';
import { ContainerHub, type ContainerHubParts, type WindowCall } from './hub';
import { ContainerLeases, type ServerAddress } from './leases';
import { LentKeys } from './lent-keys';
import type { ManagedProvider } from './managed-secrets';
import type { AddressPolicy } from './network';
import { containerOperationSet, readerOf } from './operation-set';
import { createSignInFetch } from './outbound';
import { recoverCutOffRuns } from './recovery';
import { prepareSubmissions } from './prepare-submissions';
import { Renewals } from './renewals';
import { SavedWorkStore } from './saved-work';
import { createStoredSecrets } from './stored-secrets';
import { readBuiltinSkills } from './skills';
import { openUserControl, type UserControl, type UserControlParts } from './user-control';
import { openFeatureData } from './user-data';
import { SignInReturns } from './peers';
import { answerWindowCall } from './window-calls';
import { createWindowRecords } from './window-records';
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
  /** Its `serverId` is this server's cluster node ID. */
  server: ServerAddress;
  /** Where there are several servers: what one is asked reaches the one that can do it. */
  cluster?: Cluster;
  /** To the user's windows, on whichever server each is connected. */
  sendToWindows: ContainerHubParts['sendToWindows'];
  addresses: AddressPolicy;
  /** How long a service may take to begin its answer, and how large a request is read whole. Each has a default. */
  gatewayLimits?: Pick<GatewayParts, 'headerTimeoutMs' | 'maxBufferedBytes'>;
  gitCredentials: GitCredentials;
  gitApprovals: GitApprovals;
  gitPolicy?: EgressPolicy;
  gitUpstreamOf?: GitAddressParts['upstreamOf'];
  /** The models the operator configured, where the server has some. */
  managedProviders?: readonly ManagedProvider[];
  storageUsage?: ProcessStores['storageUsage'];
  /** How long a lent key waits for its chat to start. Has a default. */
  unstartedLendMs?: number;
  /** How long a container may be idle, take to start or stop, or take over a call. Each has a default. */
  timing?: Pick<ContainerHubParts, 'idleStopMs' | 'readyTimeoutMs' | 'callTimeoutMs' | 'stopGraceMs' | 'now'>;
  /** How the control side and the sign-ins ask vendors and connectors, when not by the `fetch` that checks the address. */
  fetch?: typeof fetch;
  oauthCallback?: UserControlParts['oauthCallback'];
  /** The folder of the skills that ship with the app, so that a window lists them. */
  builtinSkillsDir?: string;
}

/** The public hosts anyone may clone from, and those the user keeps a credential for, within what the server allows. */
async function gitHostsOf({ gitCredentials, gitPolicy }: Pick<ControlPlaneParts, 'gitCredentials' | 'gitPolicy'>, ownerId: string): Promise<string[]> {
  const hosts = new Set(['github.com', 'gitlab.com', ...(await gitCredentials.hostsOf(ownerId))]);
  const allowed = gitPolicy?.allowedHosts ?? [];

  return [...hosts].filter((host) => !allowed.length || allowed.includes(host));
}

/** The credentials a chat may be asked to use, without their secrets: none where the server takes no personal ones. */
async function gitCredentialsOf({ gitCredentials, gitPolicy = DEFAULT_EGRESS_POLICY }: ControlPlaneParts, ownerId: string) {
  const all = gitPolicy.allowUserCredentials ? await gitCredentials.list(ownerId) : [];

  return all
    .filter((credential) => !credential.needsSignIn)
    .map(({ id, label, host, pathPrefix, isAutoApproved }) => ({ id, label, host, pathPrefix, isAsked: gitPolicy.requireApproval && !isAutoApproved }));
}

/** A window's call, answered by whoever the contract says. A key it brings is held for the chat it is about. */
function answerHoldingKeys(controlFor: (ownerId: string) => Promise<UserControl>, hub: ContainerHub, lentKeys: LentKeys) {
  return async (request: WindowCall) => {
    const { lend, ownerId, channel, args } = request;
    const routing = routingOf(channel);
    const chatId = routing?.ids?.length ? args[routing.ids[0]] : undefined;
    if (lend && routing?.usesModel && typeof chatId === 'string') {
      lentKeys.grant(ownerId, chatId, lend);
    }

    return answerWindowCall(await controlFor(ownerId), hub, request);
  };
}

/** Who answers windows: each user's control side, opened when first asked, and the containers. */
function openWindowSide(
  parts: ControlPlaneParts,
  { documents, archives, hub, lentKeys }: { documents: UserDocuments; archives: UserArchives; hub: ContainerHub; lentKeys: LentKeys }
) {
  const { appDb, features, featureDatabases, rootBlobs, cipher } = parts;
  const { records, core } = createWindowRecords(
    appDb,
    { artifacts: rootBlobs.scope('blobs'), attachments: rootBlobs.scope('attachments') },
    (ownerId, topic, payload) => hub.notify(ownerId, topic, payload)
  );
  const signIns = new SignInReturns(parts.oauthCallback?.hub, parts.cluster);
  const builtinSkills = readBuiltinSkills(parts.builtinSkillsDir);
  const controls = new Map<string, Promise<UserControl>>();
  const controlFor = (ownerId: string) => {
    let control = controls.get(ownerId);
    if (!control) {
      control = openUserControl(
        {
          appDb,
          records,
          core,
          features,
          featureDatabases,
          rootBlobs,
          documents,
          archives,
          builtinSkills,
          managedProviders: parts.managedProviders,
          storageUsage: parts.storageUsage,
          cipher,
          addresses: parts.addresses,
          fetch: parts.fetch,
          git: {
            credentials: parts.gitCredentials,
            approvals: parts.gitApprovals,
            policy: parts.gitPolicy,
            // The hosts a container may clone from follow the credentials, and are part of its settings.
            changed: (user) => {
              hub.notify(user, 'settings');
              hub.notify(user, 'approvals');
            }
          },
          runningChats: (user) => hub.runningChats(user),
          sendToWindows: parts.sendToWindows,
          oauthCallback: parts.oauthCallback,
          onSignInBegun: (user, page) => signIns.begun(user, page)
        },
        ownerId
      );
      // A failed opening is tried again at the next call.
      control.catch(() => controls.delete(ownerId));
      controls.set(ownerId, control);
    }

    return control;
  };

  const answer = prepareSubmissions(answerHoldingKeys(controlFor, hub, lentKeys), hub, records.threads, parts.sendToWindows);

  const frame = async (ownerId: string, pathname: string, search?: string) => {
    const control = await controlFor(ownerId);

    return control.frame(pathname, search);
  };

  const close = async () => {
    lentKeys.clear();
    hub.close();
    for (const control of controls.values()) {
      const opened = await control;
      await opened.close();
    }
  };

  /** The page a browser is shown when it comes back from a connector's sign-in. */
  const finishSignIn = (address: URL) => signIns.finish(address);

  return { answer, frame, close, finishSignIn };
}

/** The rows a user's documents and archives are in. Their container is told of each change. */
function openUserFiles({ appDb, cipher, rootBlobs }: Pick<ControlPlaneParts, 'appDb' | 'cipher' | 'rootBlobs'>, hub: ContainerHub) {
  const documents = new UserDocuments(appDb, cipher, (ownerId, names) => {
    const topics = new Set<NoticeTopic>(names.map((name) => (name.startsWith('mcp') ? 'connectors' : 'settings')));
    topics.forEach((topic) => hub.notify(ownerId, topic));
  });
  const archives = new UserArchives(appDb, rootBlobs.scope('archives'), (ownerId) => hub.notify(ownerId, 'extensions'));

  return { documents, archives };
}

/** One reader of the operations for each user, over their features' data. */
function readersOf({ features, featureDatabases, rootBlobs }: ControlPlaneParts, core: CoreData, own: Parameters<typeof containerOperationSet>[2]) {
  const readers = new Map<string, Promise<OperationReader>>();

  return (ownerId: string) => {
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
}

/** The gateway and the git address: where a container reaches other services, with the secrets put on here. */
function openOutwardAddresses(
  parts: ControlPlaneParts,
  {
    documents,
    stores,
    lentKeys,
    hub,
    ownsChat
  }: {
    documents: UserDocuments;
    stores: DatabaseData;
    lentKeys: LentKeys;
    hub: ContainerHub;
    ownsChat: GatewaySecretParts['ownsChat'];
  }
) {
  const { appDb, features, cipher, server, addresses } = parts;
  const gateway = createGateway({
    addresses,
    ...parts.gatewayLimits,
    secretOf: createSecretSource({
      documents,
      stored: createStoredSecrets(documents, cipher, [...features.flatMap((feature) => feature.providers?.() ?? []), ...(parts.managedProviders ?? [])]),
      renewals: new Renewals(appDb),
      signInFetch: parts.fetch ?? createSignInFetch(addresses),
      lentKey: (ownerId, chatId, providerId) => lentKeys.keyOf(ownerId, chatId, providerId),
      managed: (id) => parts.managedProviders?.find((provider) => provider.meta.id === id),
      cipher,
      features,
      ownsChat,
      recordUsage: (ownerId, call) => runAsOwner(ownerId, () => stores.usage.record(call))
    })
  });
  const git = createGitAddress({
    credentials: parts.gitCredentials,
    approvals: parts.gitApprovals,
    policy: parts.gitPolicy,
    upstreamOf: parts.gitUpstreamOf,
    serverUrl: server.serverUrl,
    headerTimeoutMs: parts.gatewayLimits?.headerTimeoutMs,
    addresses,
    runningChats: (ownerId) => hub.runningChats(ownerId),
    ownsChat
  });

  return { gateway, git };
}

function openLeases(parts: ControlPlaneParts, stores: DatabaseData, onVersionMismatch: (ownerId: string, epoch: number) => void) {
  const { appDb } = parts;

  return new ContainerLeases(appDb, {
    onVersionMismatch,
    release: (containerId) => parts.provisioner.release?.(containerId),
    orphanExitMs: ORPHAN_EXIT_MS,
    recover: async (ownerId) => {
      const interrupted = await runAsOwner(ownerId, () => recoverCutOffRuns(appDb, stores, ownerId));
      for (const threadId of interrupted) {
        parts.sendToWindows(ownerId, null, 'chat:delta', {
          threadId,
          seq: 0,
          at: Date.now(),
          transient: true,
          item: { kind: 'event', event: { type: 'run_interrupted' } }
        });
      }
    }
  });
}

export function createContainerControlPlane(parts: ControlPlaneParts) {
  const { appDb, features, rootBlobs, cipher, server } = parts;
  const stores = createDatabaseData(appDb);
  const core: CoreData = {
    ...stores,
    ...createDatabaseFiles(appDb, { artifacts: rootBlobs.scope('blobs'), attachments: rootBlobs.scope('attachments') })
  };
  const ownsChat = (ownerId: string, chatId: string) => runAsOwner(ownerId, async () => !!(await stores.threads.get(chatId)));

  const starterOf = (ownerId: string, chatId: string) =>
    runAsOwner(ownerId, async () => {
      const chat = await stores.threads.get(chatId);

      return chat?.parentId ?? undefined;
    });
  const lentKeys = new LentKeys(starterOf, parts.unstartedLendMs);
  const leases = openLeases(parts, stores, (ownerId, epoch) => hub.refuseImage(ownerId, epoch));
  const gitRequests = new GitApprovalRequests({ credentials: parts.gitCredentials, approvals: parts.gitApprovals });
  const hub = new ContainerHub({
    onEvent: (ownerId, channel, payload) => gitRequests.takeEvent(ownerId, channel, payload),
    onCall: ({ ownerId, channel, args }) => gitRequests.takeCall(ownerId, channel, args),
    leases,
    server,
    provisioner: parts.provisioner,
    cluster: parts.cluster,
    sendToWindows: parts.sendToWindows,
    onRunningChats: (ownerId, runningChats) => lentKeys.takeRunning(ownerId, runningChats),
    ...parts.timing
  });

  const { documents, archives } = openUserFiles(parts, hub);
  const savedWork = new SavedWorkStore(appDb, rootBlobs.scope('saved-work'), async (projectId) => !!(await stores.projects.get(projectId)));

  const own = {
    table: CONTAINER_OPERATIONS,
    implementation: createContainerData({
      providers: features.flatMap((feature) => feature.providers?.() ?? []),
      managedProviders: parts.managedProviders,
      documents,
      isAgentDocument: (name) => parts.features.some((feature) => feature.agentDocuments?.(name)),
      archives,
      savedWork,
      projects: stores.projects,
      cipher,
      gitHosts: (ownerId) => gitHostsOf(parts, ownerId),
      gitCredentials: (ownerId) => gitCredentialsOf(parts, ownerId)
    })
  };
  const readerFor = readersOf(parts, core, own);

  const { gateway, git } = openOutwardAddresses(parts, { documents, stores, lentKeys, hub, ownsChat });
  const routes = new ContainerRoutes({
    leases,
    operations: createContainerOperations({ appDb, leases, readerFor }),
    gateway,
    git,
    archives,
    savedWork,
    hub
  });

  return {
    leases,
    hub,
    routes,
    documents,
    archives,
    savedWork,
    stores,
    core,
    ...openWindowSide(parts, { documents, archives, hub, lentKeys })
  };
}

export type ContainerControlPlane = ReturnType<typeof createContainerControlPlane>;
