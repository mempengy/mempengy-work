// The control plane server: it keeps lasting data and secrets, answers windows from them or passes their calls to each user's
// disposable agent container, and starts containers on demand. Nothing here runs a command or holds a project's files.
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { connectorCallbackUrl, OAuthCallbackHub } from '@mempengy/core/agent/mcp/mcp-auth';
import { createContainerControlPlane, type ContainerControlPlane } from '@mempengy/core/container/control/control-plane';
import type { ContainerStartContext } from '@mempengy/core/container/control/hub-parts';
import { openServerStorage, type ServerStorage } from '@mempengy/core/container/control/server-storage';
import { readAddressPolicy } from '@mempengy/core/container/control/environment';
import { mountedFor, renderTemplate, type PersonIdentity } from '@mempengy/core/provisioning/locations';
import { withWindowNotices } from '@mempengy/core/ipc/notices';
import { setEventHub } from '@mempengy/core/push';
import { PLACED_CHANNELS } from '@mempengy/core/container/placement';
import { FILE_PART_CHANNEL, type FilePart } from '@mempengy/core/container/protocol';
import { Renewals } from '@mempengy/core/container/control/renewals';
import { GitHosting } from '@mempengy/core/git-hosting/hosting';
import { createGitOAuthPendingStore } from '@mempengy/core/git-hosting/pending-store';
import { DEFAULT_EGRESS_POLICY } from '@mempengy/core/git-egress/egress';
import { createNodePlatform } from '@mempengy/core/platform';
import { currentOwnerId, runAsOwner, setMissingOwnerPolicy } from '@mempengy/core/ownership';
import { isDatabaseReady } from '@mempengy/core/storage';
import { mainFeatures } from '@mempengy/features/main';
import type { Channel, PublicSettings, SettingsPatch } from '@mempengy/shared/ipc';
import { coreRouting } from '@mempengy/shared/ipc/routing';
import type { HostCapability } from '@mempengy/shared/places';
import { theme } from '@mempengy/themes/active';
import { DesktopKeys } from './byok';
import { remoteBlobProblem } from './blob-config';
import { headlessFeaturesOf } from './features';
import type { ComputeStartConfig, HubConfig } from './hub/config';
import { startHttpServer, type Download, type RpcHandler, type RunningHttpServer } from './http-server';
import { getUser } from './identity';
import { loadManagedModels } from './managed-models';
import { loadProvisioner, provisionerSettings, type ProvisionerKind } from './provisioners';
import { DeploymentError, sharedTrustProblem, type Deployment } from './roles';
import { hubFactory, printAccess } from './sign-in';
import { BusEventHub, createSharedStateFromBus } from './state';
import { currentKeyLend, TurnKeys } from './turn-keys';

const SWEEP_MS = 5000;
const DEFAULT_IDLE_MINUTES = 30;
const CLOSE_TIMEOUT_MS = 10_000;

export interface ControlOptions {
  deployment: Deployment;
  hubConfig: HubConfig | undefined;
  argValue: (flag: string) => string | undefined;
}

const isProvisionerKind = (kind: string): kind is ProvisionerKind => ['process', 'docker', 'kubernetes', 'module'].includes(kind);

/** What the administrator set, or a sentence that says what is missing. */
export function readSettings({ deployment, hubConfig }: { deployment: Deployment; hubConfig: HubConfig | undefined }, environment = process.env) {
  const isMultiReplica = Boolean(environment.PENGY_PEER_URL?.trim()) || environment.PENGY_MULTI_REPLICA === 'true';
  const databaseUrl = environment.PENGY_DATABASE_URL?.trim() || undefined;
  const isPostgres = Boolean(databaseUrl && /^postgres(ql)?:/.test(databaseUrl));
  if (isMultiReplica && !isPostgres) {
    throw new DeploymentError('Multi-replica servers keep shared state in PostgreSQL: set PENGY_DATABASE_URL to its address.');
  }

  if (databaseUrl && !isPostgres && !/^(sqlite|file):/.test(databaseUrl)) {
    throw new DeploymentError('PENGY_DATABASE_URL must be a PostgreSQL (postgres://) or SQLite (sqlite:// / file:) address.');
  }

  const blobProblem = remoteBlobProblem(environment.PENGY_BLOB_URL, { isMultiReplica });
  if (blobProblem) {
    throw new DeploymentError(blobProblem);
  }

  if (!environment.PENGY_SECRET_KEY) {
    throw new DeploymentError('The server keeps people’s keys and sign-ins: set PENGY_SECRET_KEY, which seals them.');
  }

  const configured = hubConfig?.compute.provisioner;
  const kind = configured && configured !== 'none' ? configured : (environment.PENGY_PROVISIONER ?? 'none');
  if (!isProvisionerKind(kind)) {
    throw new DeploymentError('The server starts a container for each user: set PENGY_PROVISIONER to process, docker or kubernetes.');
  }

  // A process of this machine reads what this server reads.
  const trust = kind === 'process' && hubConfig ? sharedTrustProblem({ ...deployment, hasLocalCompute: true }, true) : null;
  if (trust) {
    throw new DeploymentError(trust);
  }

  return { databaseUrl, kind, isMultiReplica, addresses: readAddressPolicy(environment) };
}

/** How long a container with nothing to do is kept. 0 keeps it. The variable says it over the Hub config, which always has a value. */
function idleStopMs(settings: Partial<ComputeStartConfig>, environment = process.env): number {
  const minutes = Number(environment.PENGY_IDLE_EXIT_MINUTES || (settings.idleExitMinutes ?? DEFAULT_IDLE_MINUTES));

  return minutes > 0 ? minutes * 60_000 : Number.POSITIVE_INFINITY;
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
  const handlers = Object.fromEntries(
    PLACED_CHANNELS.map((channel): [string, RpcHandler] => {
      const call: RpcHandler = (senderId, ...args) => ask(senderId, channel, args);

      // The person's other windows are told of what a call changed, wherever it was answered. A feature says so itself.
      return [channel, channel in coreRouting ? withWindowNotices(channel as Channel, call) : call];
    })
  );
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

  return [
    ...new Set<HostCapability>([
      'livestreamBrowser',
      'repositoryProjects',
      'portTunnel',
      'clientBridge',
      ...(isByokAllowed ? (['byok'] as const) : []),
      ...offered
    ])
  ].filter((capability) => capability !== 'nativeBrowser');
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

/** Resolves a human-readable identifier for a provisioned container's environment: username, falling back to email, then subject. */
function usernameForOwner(ownerId: string): string {
  const user = getUser();
  const candidates =
    user.id === ownerId
      ? [
          typeof user.attributes?.username === 'string' ? user.attributes.username : undefined,
          typeof user.claims?.preferred_username === 'string' ? user.claims.preferred_username : undefined,
          typeof user.claims?.username === 'string' ? user.claims.username : undefined,
          user.email
        ]
      : [];
  const separatorIndex = ownerId.indexOf(':');
  const subject = separatorIndex >= 0 ? ownerId.slice(separatorIndex + 1) : ownerId;
  for (const candidate of [...candidates, subject, ownerId]) {
    const trimmed = candidate?.trim();
    if (trimmed && !/[\u0000-\u001f\u007f]/.test(trimmed)) {
      return trimmed;
    }
  }

  return ownerId;
}

/** Resolves per-user provisioning context (identity, mounted locations, workspace root, default profile, and username). */
export function startContextForOwner(ownerId: string, hubConfig: HubConfig | undefined, settings: Partial<ComputeStartConfig>): ContainerStartContext {
  const user = getUser();
  const isCurrentUser = user.id === ownerId;
  const identity: PersonIdentity = {
    groups: isCurrentUser ? (user.groups ?? []) : [],
    attributes: isCurrentUser ? (user.attributes ?? {}) : {}
  };
  const locations = hubConfig?.locations.length ? mountedFor(hubConfig.locations, identity) : undefined;
  const workspaceRoot = settings.workspaceRoot ? renderTemplate(settings.workspaceRoot, { attributes: identity.attributes, workspaceId: ownerId }) : undefined;
  const profile = settings.profiles?.[0]?.id;

  return {
    ...(identity.groups.length || Object.keys(identity.attributes).length ? { identity } : {}),
    ...(locations?.length ? { locations } : {}),
    ...(workspaceRoot ? { workspaceRoot } : {}),
    ...(profile ? { profile } : {}),
    username: usernameForOwner(ownerId)
  };
}

/** The control plane over what is stored, with what starts containers and the models this server has beside people's own. */
async function openPlane(
  { storage, platform, events }: { storage: ServerStorage; platform: Node['platform']; events: Node['events'] },
  { kind, addresses, port, dataDir, publicUrl, hubConfig, argValue }: PlaneStart
) {
  const settings = provisionerSettings(hubConfig?.compute);
  const { provisioner, hubUrl, where } = await loadProvisioner(kind, settings, { dataDir, port }, { hubConfig });
  if (hubConfig?.locations.length && provisioner.serves) {
    for (const location of hubConfig.locations) {
      const service = await provisioner.serves(location);
      if (!service.mount && !service.stage) {
        throw new DeploymentError(`Location "${location.id}" cannot be served by ${provisioner.id}: ${service.reason ?? 'not supported'}`);
      }
    }
  }

  const oauthCallbackHub = new OAuthCallbackHub();
  const providersFile = argValue('--providers') ?? process.env.PENGY_PROVIDERS_FILE;
  const managedProviders = providersFile ? await loadManagedModels(providersFile) : [];
  // Its keys go on a request in the gateway; this is only what a window may lend and see.
  const desktopKeys = process.env.PENGY_ALLOW_BYOK === 'true' ? new DesktopKeys(new TurnKeys()) : undefined;
  const { servers: gitServers, ...gitPolicy } = hubConfig?.git ?? { ...DEFAULT_EGRESS_POLICY, servers: undefined };
  const git = new GitHosting({
    db: storage.appDb,
    cipher: platform.cipher,
    providers: storage.features.flatMap((feature) => feature.gitProviders ?? []),
    admin: gitServers,
    policy: gitPolicy,
    // A browser comes back from a server's sign-in page to the Hub, which keeps the OAuth app's secret if it has one.
    redirect: { kind: 'hub', publicUrl: publicUrl ?? `http://127.0.0.1:${port}` },
    appName: theme.brand.appName,
    canKeepClientSecrets: true,
    // A wrong entry in the Hub configuration stops the start, as any other mistake there does.
    isStrict: true,
    renewals: new Renewals(storage.appDb),
    pendingStore: createGitOAuthPendingStore(storage.appDb, platform.cipher)
  });
  const plane = createContainerControlPlane({
    appDb: storage.appDb,
    features: storage.features,
    featureDatabases: storage.featureDatabases,
    rootBlobs: storage.stores.rootBlobs,
    storageUsage: storage.stores.storageUsage,
    cipher: platform.cipher,
    secretKey: process.env.PENGY_SECRET_KEY!,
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
    git,
    oauthCallback: publicUrl ? { url: connectorCallbackUrl(publicUrl)!, hub: oauthCallbackHub } : undefined,
    builtinSkillsDir: join(process.cwd(), 'skills'),
    usernameOf: usernameForOwner,
    startContextOf: (ownerId) => startContextForOwner(ownerId, hubConfig, settings),
    peerUrl: process.env.PENGY_PEER_URL?.trim() || undefined,
    timing: { idleStopMs: idleStopMs(settings), ...(settings.readyTimeoutSec ? { readyTimeoutMs: settings.readyTimeoutSec * 1000 } : {}) }
  });

  return { plane, where, desktopKeys };
}

export async function runContainerControl({ deployment, hubConfig, argValue }: ControlOptions): Promise<void> {
  // A server has many users: work with no user behind it fails.
  setMissingOwnerPolicy('refuse');
  const { databaseUrl, kind, addresses } = readSettings({ deployment, hubConfig });
  const { port, host, dataDir, token, staticDir, publicUrl } = readStartOptions(argValue);

  const storage = await openServerStorage({
    dataDir,
    databaseUrl,
    features: headlessFeaturesOf(mainFeatures),
    blobUrl: process.env.PENGY_BLOB_URL,
    limits: hubConfig?.storage ?? {},
    nodeId: process.env.PENGY_NODE_ID?.trim()
  });
  const state = createSharedStateFromBus(storage.appDb, storage.bus.windowEvents);
  const { platform, events } = createNodePlatform({ appVersion: '0.1.0', events: new BusEventHub(state.bus) });
  setEventHub(events);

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
      handleGitOAuthCallback: (url) => plane.finishGitSignIn(url),
      containers: plane.routes,
      openTunnel: (socket, target) => plane.tunnels.openFromClient(socket, target),
      openClientBridge: (socket, target) => plane.clientBridge.attach(socket, target),
      isReady: () => isDatabaseReady(storage.appDb),
      roles: [...deployment.roles],
      state,
      createHub: hubFactory(hubConfig, state),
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
  });
}

/** Containers go on while the server is down, and find it again when it is back. */
function stopOnSignal(running: RunningHttpServer, plane: ContainerControlPlane, closeStorage: () => Promise<void>): void {
  const sweep = setInterval(() => void plane.sweep().catch((error: unknown) => console.warn('[containers] Could not sweep:', error)), SWEEP_MS);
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
