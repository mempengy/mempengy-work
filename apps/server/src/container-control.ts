// The server of the design where the agent runs in each user's own container (PENGY_AGENT_IN_CONTAINER=1): it keeps the data and the
// secrets, answers windows from them or passes their calls to the user's container, and starts containers. Nothing here runs a command
// or holds a project's files. Sign-in, sessions, pairing, static files, blobs and the windows' socket are the other server's.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { connectorCallbackUrl, OAuthCallbackHub } from '@mempengy/core/agent/mcp-auth';
import { createProcessStores } from '@mempengy/core/boot/stores';
import { Cluster } from '@mempengy/core/cluster';
import { createContainerControlPlane, type ContainerControlPlane } from '@mempengy/core/container/control/control-plane';
import { readAddressPolicy } from '@mempengy/core/container/control/environment';
import { PLACED_CHANNELS } from '@mempengy/core/container/placement';
import { FILE_PART_CHANNEL, type FilePart } from '@mempengy/core/container/protocol';
import { createFeatureDatabases, registerFeatureStatics } from '@mempengy/core/contrib-host/host';
import { openAppDatabase } from '@mempengy/core/domains';
import { GitCredentials } from '@mempengy/core/git-credentials';
import { GitApprovals } from '@mempengy/core/git-egress/approvals';
import { appPaths } from '@mempengy/core/paths';
import { createNodePlatform } from '@mempengy/core/platform';
import { currentOwnerId, runAsOwner, setMissingOwnerPolicy } from '@mempengy/core/ownership';
import { nodeIdIn } from '@mempengy/core/run-leases';
import { isDatabaseReady, storageRegistry } from '@mempengy/core/storage';
import { mainFeatures } from '@mempengy/features/main';
import type { PublicSettings, SettingsPatch } from '@mempengy/shared/ipc';
import type { HostCapability } from '@mempengy/shared/places';
import { theme } from '@mempengy/themes/active';
import { DesktopKeys } from './byok';
import type { ControlOptions } from './control';
import { headlessFeaturesOf } from './features';
import type { ComputeStartConfig, HubConfig } from './hub/config';
import { startHttpServer, type Download, type RpcHandler, type RunningHttpServer } from './http-server';
import { loadManagedModels } from './managed-models';
import { createProvisioner, provisionerSettings, type ProvisionerKind } from './provisioners';
import { DeploymentError, sharedTrustProblem, type Deployment } from './roles';
import { hubFactory, printAccess } from './sign-in';
import { BusEventHub, createDatabaseState } from './state';
import { currentKeyLend, TurnKeys } from './turn-keys';

const SWEEP_MS = 5000;
/** A window's call passed to another server may wait for a container to start. */
const CLUSTER_CALL_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_IDLE_MINUTES = 30;
const CLOSE_TIMEOUT_MS = 10_000;

const isProvisionerKind = (kind: string): kind is ProvisionerKind => ['process', 'docker', 'kubernetes'].includes(kind);

/** What the administrator set, or a sentence that says what is missing. */
function readSettings({ deployment, hubConfig }: { deployment: Deployment; hubConfig: HubConfig | undefined }, environment = process.env) {
  const databaseUrl = environment.PENGY_DATABASE_URL;
  if (!databaseUrl || !/^postgres(ql)?:/.test(databaseUrl)) {
    throw new DeploymentError('PENGY_AGENT_IN_CONTAINER=1 keeps everything in PostgreSQL: set PENGY_DATABASE_URL to its address.');
  }

  if (!environment.PENGY_SECRET_KEY) {
    throw new DeploymentError('PENGY_AGENT_IN_CONTAINER=1 keeps people’s keys and sign-ins: set PENGY_SECRET_KEY, which seals them.');
  }

  const configured = hubConfig?.compute.provisioner;
  const kind = configured && configured !== 'none' ? configured : (environment.PENGY_PROVISIONER ?? 'none');
  if (!isProvisionerKind(kind)) {
    throw new DeploymentError('PENGY_AGENT_IN_CONTAINER=1 starts a container for each user: set PENGY_PROVISIONER to process, docker or kubernetes.');
  }

  // A process of this machine reads what this server reads.
  const trust = kind === 'process' && hubConfig ? sharedTrustProblem({ ...deployment, hasLocalCompute: true }, true) : null;
  if (trust) {
    throw new DeploymentError(trust);
  }

  return { databaseUrl, kind, addresses: readAddressPolicy(environment) };
}

/** How long a container with nothing to do is kept. 0 keeps it. The variable says it over the Hub config, which always has a value. */
function idleStopMs(settings: Partial<ComputeStartConfig>, environment = process.env): number {
  const minutes = Number(environment.PENGY_IDLE_EXIT_MINUTES || (settings.idleExitMinutes ?? DEFAULT_IDLE_MINUTES));

  return minutes > 0 ? minutes * 60_000 : Number.POSITIVE_INFINITY;
}

interface Stored {
  dataDir: string;
  databaseUrl: string;
}

/** The database, the files and the line to the other servers on them. */
async function openStorage({ dataDir, databaseUrl }: Stored, hubConfig: HubConfig | undefined) {
  const paths = appPaths(dataDir, join(dataDir, 'cache'));
  for (const dir of [paths.history, paths.config, paths.user, paths.cache]) {
    mkdirSync(dir, { recursive: true });
  }

  const backend = await storageRegistry.openDatabase(databaseUrl, { defaultPath: paths.db, featureDir: join(paths.history, 'feature-databases') });
  const appDb = await openAppDatabase(backend);
  if (appDb.rowSecurity?.bypasses) {
    console.warn(
      `[database] The role "${appDb.rowSecurity.role}" skips row-level security, so users are kept apart only by the app's own query rule. Connect as a role that is not a superuser and does not have BYPASSRLS.`
    );
  }

  const blobs = await storageRegistry.openBlobStore(process.env.PENGY_BLOB_URL, { defaultDir: paths.history });
  const stores = createProcessStores(paths, { appDb }, { blobs, limits: () => hubConfig?.storage ?? {} });
  const nodeId = process.env.PENGY_NODE_ID?.trim() || nodeIdIn(join(paths.config, 'node-id'));
  const notifications = backend.notifications!;
  const cluster = new Cluster(appDb, notifications, {
    nodeId,
    callTimeoutMs: CLUSTER_CALL_TIMEOUT_MS,
    onFailure: (failure) => console.warn(`[cluster] ${failure.message}`)
  });
  const features = headlessFeaturesOf(mainFeatures);
  registerFeatureStatics(features);
  const featureDatabases = createFeatureDatabases(backend.openFeature);

  return {
    appDb,
    stores,
    cluster,
    nodeId,
    features,
    featureDatabases,
    async close() {
      await cluster.close();
      await notifications.close();
      await featureDatabases.close();
      await appDb.destroy();
    }
  };
}

/** Reads a file of a chat from the user's container, a part at a time. */
function containerDownloads(plane: ContainerControlPlane) {
  return async (path: string, threadId?: string): Promise<Download | null> => {
    const ownerId = currentOwnerId();
    const read = (offset: number) =>
      runAsOwner(ownerId, () =>
        plane.hub.call({ ownerId, senderId: 'server', channel: FILE_PART_CHANNEL, args: [path, threadId ?? null, offset] })
      ) as Promise<FilePart | null>;
    const first = await read(0);
    if (!first) {
      return null;
    }

    const { name, size, modifiedMs } = first;

    async function* parts() {
      let part = first!;
      for (let offset = 0; offset < size; offset += part.bytes.byteLength) {
        if (offset > 0) {
          const next = await read(offset);
          if (!next || next.size !== size || next.modifiedMs !== modifiedMs || !next.bytes.byteLength) {
            throw new Error('The file changed while it was being downloaded.');
          }

          part = next;
        }

        yield part.bytes;
      }
    }

    return { name, size, body: Readable.from(parts(), { objectMode: false }) };
  };
}

/** A choice of a lent model is the app's to keep and goes with each message, so it is not stored; the rest is stored as ever. */
function keepLentChoicesInTheApp(handlers: Record<string, RpcHandler>, desktopKeys: DesktopKeys): void {
  const read = handlers['settings:get'];
  const wrap = (channel: 'settings:update' | 'settings:setVariant' | 'settings:selectModelVariant', isLent: (args: unknown[]) => boolean) => {
    const change = handlers[channel];
    handlers[channel] = async (senderId, ...args) => {
      const settings = await (isLent(args) ? read(senderId) : change(senderId, ...args));

      return desktopKeys.publicSettings(settings as PublicSettings);
    };
  };

  wrap('settings:update', ([patch]) => desktopKeys.select(patch as SettingsPatch));
  wrap('settings:setVariant', ([model, variant]) => desktopKeys.setVariant(model as string, variant as string));
  wrap('settings:selectModelVariant', ([model, variant]) => desktopKeys.selectVariant(model as string, variant as string));
}

/** Every window call of this build, and the three that are about the server and nobody's data. */
function windowHandlers(plane: ContainerControlPlane, capabilities: HostCapability[], appVersion: string): Record<string, RpcHandler> {
  const ask = (senderId: string, channel: string, args: unknown[]) =>
    plane.answer({ ownerId: currentOwnerId(), senderId, channel, args, lend: currentKeyLend() });
  const handlers = Object.fromEntries(PLACED_CHANNELS.map((channel): [string, RpcHandler] => [channel, (senderId, ...args) => ask(senderId, channel, args)]));
  handlers['server:ping'] = () => ({ ok: true, surface: 'web', version: appVersion });
  handlers['app:ready'] = () => undefined;
  handlers['app:environment'] = () => ({ surface: 'web', platform: 'server', capabilities, appVersion });
  handlers['app:library'] = async (senderId) => ({
    tree: await ask(senderId, 'workspaces:list', []),
    page: await ask(senderId, 'threads:page', [0, 50])
  });

  return handlers;
}

function capabilitiesOf(features: typeof mainFeatures, isByokAllowed: boolean): HostCapability[] {
  const offered = features.flatMap((feature) => feature.manifest.hostCapabilities ?? []);

  return [...new Set<HostCapability>(['livestreamBrowser', ...(isByokAllowed ? (['byok'] as const) : []), ...offered])].filter(
    (capability) => capability !== 'nativeBrowser'
  );
}

/** Where this server listens, keeps its files and is reached, from its arguments or variables. */
function readStartOptions(argValue: ControlOptions['argValue']) {
  const port = Number(argValue('--port') ?? process.env.PORT ?? 47800);
  const host = argValue('--host') ?? process.env.HOST ?? '127.0.0.1';
  const dataDir = resolve(argValue('--data-dir') ?? process.env.PENGY_DATA_DIR ?? join(homedir(), '.mempengy-server'));
  const token = argValue('--token') ?? process.env.PENGY_SERVER_TOKEN ?? randomBytes(24).toString('hex');
  const staticDir = resolve(argValue('--static-dir') ?? join(process.cwd(), 'out/renderer'));
  const publicUrl = argValue('--public-url') ?? process.env.PENGY_PUBLIC_URL;

  return { port, host, dataDir, token, staticDir, publicUrl };
}

type Node = ReturnType<typeof createNodePlatform>;

interface PlaneStart {
  kind: ProvisionerKind;
  addresses: ReturnType<typeof readAddressPolicy>;
  port: number;
  dataDir: string;
  publicUrl: string | undefined;
  hubConfig: HubConfig | undefined;
  argValue: ControlOptions['argValue'];
}

/** The control plane over what is stored, with what starts containers and the models this server has beside people's own. */
async function openPlane(
  { storage, platform, events }: { storage: Awaited<ReturnType<typeof openStorage>>; platform: Node['platform']; events: Node['events'] },
  { kind, addresses, port, dataDir, publicUrl, hubConfig, argValue }: PlaneStart
) {
  const settings = provisionerSettings(hubConfig?.compute);
  const { provisioner, hubUrl, where } = createProvisioner(kind, settings, { dataDir, port });
  const oauthCallbackHub = new OAuthCallbackHub();
  const providersFile = argValue('--providers') ?? process.env.PENGY_PROVIDERS_FILE;
  const managedProviders = providersFile ? await loadManagedModels(providersFile) : [];
  // Its keys go on a request in the gateway; this is only what a window may lend and see.
  const desktopKeys = process.env.PENGY_ALLOW_BYOK === 'true' ? new DesktopKeys(new TurnKeys()) : undefined;
  const gitCredentials = new GitCredentials(storage.appDb, platform.cipher);
  const plane = createContainerControlPlane({
    appDb: storage.appDb,
    features: storage.features,
    featureDatabases: storage.featureDatabases,
    rootBlobs: storage.stores.rootBlobs,
    cipher: platform.cipher,
    provisioner,
    server: { serverId: storage.nodeId, serverUrl: hubUrl },
    cluster: storage.cluster,
    // A container names the window it answers, so what it sends is held to its own user's windows.
    sendToWindows: (ownerId, senderId, channel, payload) =>
      runAsOwner(ownerId, () => {
        if (senderId) {
          events.push(senderId, channel as 'contrib:event', payload as never);
        } else {
          events.broadcast(channel as 'contrib:event', payload as never);
        }
      }),
    addresses,
    managedProviders,
    gitCredentials,
    gitApprovals: new GitApprovals(),
    gitPolicy: hubConfig?.git,
    oauthCallback: publicUrl ? { url: connectorCallbackUrl(publicUrl)!, hub: oauthCallbackHub } : undefined,
    builtinSkillsDir: join(process.cwd(), 'skills'),
    timing: { idleStopMs: idleStopMs(settings), ...(settings.readyTimeoutSec ? { readyTimeoutMs: settings.readyTimeoutSec * 1000 } : {}) }
  });

  return { plane, where, desktopKeys };
}

export async function runContainerControl({ deployment, hubConfig, argValue }: ControlOptions): Promise<void> {
  // A server has many users: work with no user behind it fails.
  setMissingOwnerPolicy('refuse');
  const { databaseUrl, kind, addresses } = readSettings({ deployment, hubConfig });
  const { port, host, dataDir, token, staticDir, publicUrl } = readStartOptions(argValue);

  const storage = await openStorage({ dataDir, databaseUrl }, hubConfig);
  const { state, close: closeState } = await createDatabaseState(databaseUrl, (failure) => console.error(`[mempengy-server] Shared state: ${failure.message}`));
  const { platform, events } = createNodePlatform({ appVersion: '0.1.0', events: new BusEventHub(state.bus) });

  const { plane, where, desktopKeys } = await openPlane({ storage, platform, events }, { kind, addresses, port, dataDir, publicUrl, hubConfig, argValue });

  const capabilities = capabilitiesOf(storage.features, !!desktopKeys);
  const handlers = windowHandlers(plane, capabilities, platform.appVersion);
  if (desktopKeys) {
    keepLentChoicesInTheApp(handlers, desktopKeys);
  }

  const running = await startHttpServer(
    {
      token,
      handlers,
      desktopKeys,
      allowByokHttp: process.env.PENGY_ALLOW_BYOK_HTTP === 'true',
      events,
      blobs: storage.stores.blobs,
      storageLimits: hubConfig?.storage,
      handleFrameRequest: (pathname, search) => plane.frame(currentOwnerId(), pathname, search),
      openDownload: containerDownloads(plane),
      handleOAuthCallback: (url) => plane.finishSignIn(url),
      containers: plane.routes,
      isReady: () => isDatabaseReady(storage.appDb),
      roles: [...deployment.roles],
      state,
      createHub: hubFactory(hubConfig),
      staticDir: existsSync(staticDir) ? staticDir : undefined,
      host: {
        name: process.env.PENGY_SERVER_NAME ?? `${theme.brand.shortName} Server`,
        mode: 'server',
        auth: hubConfig ? 'hub' : 'token',
        version: platform.appVersion,
        capabilities
      }
    },
    port,
    host
  );

  console.log(`[mempengy-server] Listening at ${running.url}`);
  console.log(`[mempengy-server] Each user's agent runs ${where}.`);
  printAccess(running.url, token, hubConfig);
  console.log(`[mempengy-server] Data dir: ${dataDir}`);
  stopOnSignal(running, plane, async () => {
    await storage.close();
    await closeState();
  });
}

/** Containers go on while the server is down, and find it again when it is back. */
function stopOnSignal(running: RunningHttpServer, plane: ContainerControlPlane, closeStorage: () => Promise<void>): void {
  const sweep = setInterval(() => void plane.hub.sweep().catch((error: unknown) => console.warn('[containers] Could not sweep:', error)), SWEEP_MS);
  const stop = async () => {
    clearInterval(sweep);
    setTimeout(() => process.exit(0), CLOSE_TIMEOUT_MS).unref();
    const closing = running.close();
    await plane.close();
    running.server.closeAllConnections();
    await closing;
    await closeStorage();
    process.exit(0);
  };

  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}
