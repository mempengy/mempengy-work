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
import type { GitHosting } from '../../git-hosting/hosting';
import { runAsOwner } from '../../ownership';
import type { ComputeProvisioner } from '../../provisioning/types';
import type { Cipher } from '../../settings';
import type { BlobStore } from '../../storage';
import { AccessTokens } from './access-tokens';
import { UserArchives } from './archives';
import { CallTokens } from './call-tokens';
import { ClientBridgeBroker } from './client-bridge';
import { CONTAINER_OPERATIONS } from '../operations';
import { createContainerData } from './container-data';
import { UserDocuments } from './documents';
import { createGateway, type GatewayParts } from './gateway';
import { createSecretSource, type GatewaySecretParts } from './gateway-secrets';
import { createGitAddress, type GitAddressParts } from './git';
import { ContainerRoutes } from './http';
import { ContainerHub, type ContainerHubParts, type WindowCall } from './hub';
import { IdleCache } from './idle-cache';
import { ContainerLeases, type ServerAddress } from './leases';
import type { ManagedProvider } from './managed-secrets';
import type { AddressPolicy } from './network';
import { OAuthPendingStates } from './oauth-states';
import { containerOperationSet, readerOf } from './operation-set';
import { createSignInFetch } from './outbound';
import { recoverCutOffRuns } from './recovery';
import { prepareSubmissions } from './prepare-submissions';
import { Renewals } from './renewals';
import { SavedWorkStore } from './saved-work';
import { Submissions } from './submissions';
import { TokenAccess } from './token-access';
import { TunnelBroker } from './tunnels';
import { createStoredSecrets } from './stored-secrets';
import { readBuiltinSkills } from './skills';
import { openControlSide, type ControlSideHost, type UserControlParts } from './user-control';
import { openFeatureData } from './user-data';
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
  /** What the tokens given to containers are sealed and signed with. The same on every server. */
  secretKey: string;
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
  /** The people's git servers and accounts, and what the administrator allows of them. */
  git: GitHosting;
  gitUpstreamOf?: GitAddressParts['upstreamOf'];
  /** The models the operator configured, where the server has some. */
  managedProviders?: readonly ManagedProvider[];
  storageUsage?: ProcessStores['storageUsage'];
  /** How long a request with a token waits for the word that its chat runs. Has a default. */
  runningWaitMs?: number;
  /** How long a container may be idle, take to start or stop, or take over a call. Each has a default. */
  timing?: Pick<ContainerHubParts, 'idleStopMs' | 'readyTimeoutMs' | 'callTimeoutMs' | 'stopGraceMs' | 'holderCheckMs' | 'now'>;
  /** How the control side and the sign-ins ask vendors and connectors, when not by the `fetch` that checks the address. */
  fetch?: typeof fetch;
  oauthCallback?: UserControlParts['oauthCallback'];
  /** The folder of the skills that ship with the app, so that a window lists them. */
  builtinSkillsDir?: string;
  /** Human-readable identifier (username, email, or subject) exposed in a provisioned container's environment. */
  usernameOf?: ContainerHubParts['usernameOf'];
  /** Resolves per-user identity, mounted locations, workspace root, and profile for container provisioning. */
  startContextOf?: ContainerHubParts['startContextOf'];
  /** This replica's own reachable address for containers when another replica holds the user's container (multi-replica tunnels). */
  peerUrl?: string;
}

/** The servers the user can use, in the setup of their container, for its features' providers. */
async function gitServersOf({ git }: Pick<ControlPlaneParts, 'git'>, ownerId: string) {
  const view = await git.view(ownerId);

  return view.servers;
}

/** The accounts a chat may be asked to use, without their secrets: none where the server takes no personal ones. */
async function gitAccountsOf({ git }: Pick<ControlPlaneParts, 'git'>, ownerId: string) {
  const all = await git.list(ownerId);

  return all
    .filter((account) => !account.needsSignIn)
    .map(({ id, serverId, providerId, method, label, host, pathPrefix, isAutoApproved }) => ({
      id,
      serverId,
      providerId,
      method,
      label,
      host,
      pathPrefix,
      isAsked: git.policy.requireApproval && !isAutoApproved
    }));
}

/** A window's call, answered by whoever the contract says. A key it brings is for the chat it is about. */
function answerWithLend(control: ControlSideHost, hub: ContainerHub, clientBridge: ClientBridgeBroker) {
  return async (request: WindowCall) => {
    const { lend, channel, args } = request;
    const routing = routingOf(channel);
    const chatId = routing?.ids?.length ? args[routing.ids[0]] : undefined;
    if (typeof chatId === 'string' && chatId) {
      clientBridge.noteWindowSender(request.ownerId, chatId, request.senderId);
    }

    const lentChatId = lend && routing?.usesModel && typeof chatId === 'string' ? chatId : undefined;

    return answerWindowCall(control, hub, { ...request, ...(lentChatId ? { lentChatId } : {}) });
  };
}

/** Who answers windows: one startup-built control side and the containers. */
function openWindowSide(
  parts: ControlPlaneParts,
  {
    documents,
    archives,
    hub,
    oauthStates,
    clientBridge
  }: { documents: UserDocuments; archives: UserArchives; hub: ContainerHub; oauthStates: OAuthPendingStates; clientBridge: ClientBridgeBroker }
) {
  const { appDb, features, featureDatabases, rootBlobs, cipher } = parts;
  const { records, core } = createWindowRecords(
    appDb,
    { artifacts: rootBlobs.scope('blobs'), attachments: rootBlobs.scope('attachments') },
    (ownerId, topic, payload) => hub.notify(ownerId, topic, payload)
  );
  const builtinSkills = readBuiltinSkills(parts.builtinSkillsDir);
  const control = openControlSide({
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
    git: parts.git,
    runningChats: (user) => hub.runningChats(user),
    sendToWindows: parts.sendToWindows,
    oauthCallback: parts.oauthCallback,
    oauthStates,
    now: parts.timing?.now
  });

  const answer = prepareSubmissions({
    answer: answerWithLend(control, hub, clientBridge),
    hub,
    threads: records.threads,
    submissions: new Submissions(appDb),
    cluster: parts.cluster,
    send: parts.sendToWindows
  });

  const frame = (ownerId: string, pathname: string, search?: string) => control.frame(ownerId, pathname, search);

  const close = async () => {
    hub.close();
    await control.close();
  };

  /** The page a browser is shown when it comes back from a connector's sign-in, on whichever server it reaches. */
  const finishSignIn = (address: URL) => oauthStates.finishConnector(address);

  return { answer, frame, close, finishSignIn, sweepControls: () => control.sweep() };
}

/** The rows a user's documents and archives are in. Their container is told of each change. */
function openUserFiles({ appDb, cipher, rootBlobs }: Pick<ControlPlaneParts, 'appDb' | 'cipher' | 'rootBlobs'>, hub: ContainerHub) {
  const documents = new UserDocuments(appDb, cipher, (ownerId) => hub.notify(ownerId, 'setup'));
  const archives = new UserArchives(appDb, rootBlobs.scope('archives'), (ownerId) => hub.notify(ownerId, 'setup'));

  return { documents, archives };
}

/** One reader of the operations for each user, over their features' data, evicted when idle. */
function readersOf({ features, featureDatabases, rootBlobs, timing }: ControlPlaneParts, core: CoreData, own: Parameters<typeof containerOperationSet>[2]) {
  const readers = new IdleCache<OperationReader>({ now: timing?.now });

  return {
    readerFor: (ownerId: string) =>
      readers.get(ownerId, () =>
        openFeatureData({ features, databases: featureDatabases, rootBlobs }, ownerId).then((opened) => readerOf(containerOperationSet(core, opened, own)))
      ),
    sweep: () => readers.sweep(),
    close: () => readers.close()
  };
}

/** The gateway and the git address: where a container reaches other services, with the secrets put on here. */
function openOutwardAddresses(
  parts: ControlPlaneParts,
  {
    documents,
    stores,
    tokens,
    access,
    ownsChat
  }: {
    documents: UserDocuments;
    stores: DatabaseData;
    tokens: AccessTokens;
    access: TokenAccess;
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
      tokens,
      access,
      managed: (id) => parts.managedProviders?.find((provider) => provider.meta.id === id),
      cipher,
      features,
      ownsChat,
      gitHosting: parts.git,
      recordUsage: (ownerId, call) => runAsOwner(ownerId, () => stores.usage.record(call))
    })
  });
  const git = createGitAddress({
    accounts: parts.git,
    policy: parts.git.policy,
    upstreamOf: parts.gitUpstreamOf,
    serverUrl: server.serverUrl,
    headerTimeoutMs: parts.gatewayLimits?.headerTimeoutMs,
    addresses
  });

  return { gateway, git };
}

function openLeases(parts: ControlPlaneParts, stores: DatabaseData, onVersionMismatch: (ownerId: string, epoch: number) => void) {
  const { appDb } = parts;

  return new ContainerLeases(appDb, {
    onVersionMismatch,
    release: (containerId, ownerId) => parts.provisioner.release?.(containerId, ownerId),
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
  const chatOf = (ownerId: string, chatId: string) => runAsOwner(ownerId, async () => (await stores.threads.get(chatId)) ?? undefined);
  const ownsChat = async (ownerId: string, chatId: string) => !!(await chatOf(ownerId, chatId));

  const tokens = new AccessTokens(parts.secretKey);
  const leases = openLeases(parts, stores, (ownerId, epoch) => hub.refuseImage(ownerId, epoch));
  const access = new TokenAccess({ leases, chatOf, waitMs: parts.runningWaitMs });
  const clientBridge = new ClientBridgeBroker({
    cluster: parts.cluster,
    now: parts.timing?.now,
    onCapabilitiesChanged: (ownerId, snapshot) => hub.notify(ownerId, 'client', snapshot)
  });
  const hub = new ContainerHub({
    callTokens: new CallTokens(tokens),
    leases,
    server,
    provisioner: parts.provisioner,
    cluster: parts.cluster,
    sendToWindows: parts.sendToWindows,
    usernameOf: parts.usernameOf,
    startContextOf: parts.startContextOf,
    clientBridgeCall: (ownerId, request) => clientBridge.call(ownerId, request),
    clientBridgeCancel: (ownerId, callId) => clientBridge.cancel(ownerId, callId),
    ...parts.timing
  });

  const { documents, archives } = openUserFiles(parts, hub);
  parts.git.listen({
    openExternal: (ownerId, url) => parts.sendToWindows(ownerId, null, 'app:openExternal', url),
    flowEvent: (ownerId, event) => parts.sendToWindows(ownerId, null, 'gitHosting:authFlow', event),
    changed: (ownerId) => {
      parts.sendToWindows(ownerId, null, 'gitHosting:changed', null);
      // The servers and accounts a container sees are part of its setup.
      hub.notify(ownerId, 'setup');
    }
  });
  const oauthStates = new OAuthPendingStates({
    appDb,
    documents,
    cipher,
    fetch: parts.fetch ?? createSignInFetch(parts.addresses),
    contributedProviders: [...features.flatMap((feature) => feature.providers?.() ?? []), ...(parts.managedProviders ?? [])],
    sendToWindows: parts.sendToWindows,
    cluster: parts.cluster,
    now: parts.timing?.now
  });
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
      gitHosts: (ownerId) => parts.git.serverHostsOf(ownerId),
      gitServers: (ownerId) => gitServersOf(parts, ownerId),
      gitAccounts: (ownerId) => gitAccountsOf(parts, ownerId),
      clientBridgeSnapshot: (ownerId) => clientBridge.snapshot(ownerId)
    })
  };
  const readers = readersOf(parts, core, own);

  const tunnels = new TunnelBroker({
    leases,
    requestContainerTunnel: (ownerId, request) => hub.requestTunnel(ownerId, request),
    peerUrl: parts.peerUrl
  });

  const { gateway, git } = openOutwardAddresses(parts, { documents, stores, tokens, access, ownsChat });
  const routes = new ContainerRoutes({
    leases,
    operations: createContainerOperations({ appDb, leases, readerFor: readers.readerFor }),
    gateway,
    git,
    archives,
    savedWork,
    hub,
    tunnels
  });

  const windowSide = openWindowSide(parts, { documents, archives, hub, oauthStates, clientBridge });
  const sweep = async () => {
    await hub.sweep();
    await oauthStates.sweep();
    await windowSide.sweepControls();
    await readers.sweep();
    await parts.provisioner.sweep?.();
  };

  const close = async () => {
    clientBridge.close();
    tunnels.close();
    oauthStates.close();
    await windowSide.close();
    await readers.close();
  };

  return {
    leases,
    hub,
    tunnels,
    clientBridge,
    routes,
    documents,
    archives,
    savedWork,
    stores,
    core,
    tokens,
    oauthStates,
    sweep,
    answer: windowSide.answer,
    frame: windowSide.frame,
    finishSignIn: windowSide.finishSignIn,
    /** The page a browser is shown when it comes back from a git server's sign-in. */
    finishGitSignIn: (address: URL) => parts.git.authenticator.finishCallback(address),
    close
  };
}

export type ContainerControlPlane = ReturnType<typeof createContainerControlPlane>;
