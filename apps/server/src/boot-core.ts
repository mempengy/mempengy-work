import { getCurrentThreadId } from '@mempengy/core/agent/providers/thread-context';
import { DesktopKeys } from './byok';
import { chatAccessFor, TurnKeys } from './turn-keys';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainFeatures } from '@mempengy/features/main';
import type { HostCapability } from '@mempengy/shared/places';
import { connectorCallbackUrl, OAuthCallbackHub } from '@mempengy/core/agent/mcp-auth';
import { openAgentState } from '@mempengy/core/boot/agent';
import { createProcessExtensions } from '@mempengy/core/boot/extensions';
import { openLibrary, type LibraryBackend } from '@mempengy/core/boot/library';
import { createProcessModels } from '@mempengy/core/boot/models';
import { userFilesInDatabase } from '@mempengy/core/boot/user-files';
import { routeToUsers } from '@mempengy/core/boot/routing';
import { createSessions } from '@mempengy/core/boot/runs';
import { CLOSE_USERS_TIMEOUT_MS, UserContainers } from '@mempengy/core/boot/user-containers';
import type { ProcessScope } from '@mempengy/core/boot/user';
import type { ComputeEndpoint } from '@mempengy/core/workspace/remote';
import type { ComputeProvisioning } from '@mempengy/core/provisioning/service';
import type { EgressPolicy } from '@mempengy/core/git-egress/egress';
import { createServices } from '@mempengy/core/boot/services';
import { createProcessStores } from '@mempengy/core/boot/stores';
import { currentOwnerId, LOCAL_OWNER_ID, runAsOwner, setMissingOwnerPolicy } from '@mempengy/core/ownership';
import type { StorageLimits } from '@mempengy/core/blob-quota';
import { nodeSinkRegistry } from '@mempengy/core/ipc';
import { initializeOAuthThemeTokens } from '@mempengy/core/oauth-page';
import { appPaths, type AppPaths } from '@mempengy/core/paths';
import { isDatabaseReady, type BlobStore } from '@mempengy/core/storage';
import type { EventHub, HostPlatform } from '@mempengy/core/platform/types';
import { setEventHub } from '@mempengy/core/push';
import { Shutdown } from '@mempengy/core/shutdown';
import { theme } from '@mempengy/themes/active';
import { openServerUser, type ManagedProviders, type ServerUserContainer, type ServerUserParts } from './boot-user';
import { loadManagedModels } from './managed-models';

export interface CoreRuntime {
  handlers: Record<string, (senderId: string, ...args: unknown[]) => unknown>;
  capabilities: HostCapability[];
  blobs: BlobStore;
  handleFrameRequest(pathname: string, search?: string): Promise<Response>;
  locateWorkspaceFile(path: string, threadId?: string): Promise<string | null>;
  handleOAuthCallback(url: URL): { status: number; html: string };
  clearModelAuthorizations(): void;
  desktopKeys?: DesktopKeys;
  /** Where compute runtimes dial in. */
  compute: ComputeEndpoint;
  /** Starts a computer for a chat that needs one, once the server sets what does. */
  provisioning: ComputeProvisioning;
  /** Whether the database answers: what `/readyz` reports. */
  isReady(): Promise<boolean>;
  shutdown(): Promise<void>;
}

export interface BootCoreOptions {
  database?: LibraryBackend;
  databaseUrl?: string;
  blobs?: BlobStore;
  blobUrl?: string;
  /** What each user may store. */
  storageLimits?: StorageLimits;
  publicUrl?: string;
  providersFile?: string;
  allowByok?: boolean;
  /** Where shared BYOK keys live. Defaults to memory in this process. */
  dataDir: string;
  cacheDir?: string;
  appPath?: string;
  platform: HostPlatform;
  events: EventHub;
  /** What the administrator allows for people's git credentials. */
  gitPolicy?: EgressPolicy;
  /** Folders of this machine that every user of a shared server may work in. Without them, each has only their own. */
  sharedFolders?: string[];
  /** False when this process only coordinates (a deployment that sends commands to joined computers). Default true. */
  hasLocalCompute?: boolean;
}

function loadOAuthThemeCss(appPath?: string): string {
  const candidates = [
    // From source (apps/server/src) and from the built entry (apps/server/dist): both are one folder below apps/server.
    fileURLToPath(new URL(`../../../packages/themes/src/${theme.id}/tokens.css`, import.meta.url)),
    // From a chunk of the built server, or when the app is somewhere else: the Docker image keeps packages/themes/src under its working directory.
    join(appPath ?? process.cwd(), 'packages', 'themes', 'src', theme.id, 'tokens.css')
  ];
  const cssPath = candidates.find((candidate) => existsSync(candidate));
  if (!cssPath) {
    return '';
  }

  return readFileSync(cssPath, 'utf8')
    .replace(/@import[^;]+;/g, '')
    .replace(/\.dark\s*\{([\s\S]*?)\}/, '@media (prefers-color-scheme: dark) { :root { $1 } }');
}

/** How long a user with nothing under way and no calls keeps their container. */
const IDLE_CLOSE_MS = 30 * 60_000;

interface ServerKeys {
  managedProviders: ManagedProviders;
  turnKeys: TurnKeys;
  desktopKeys?: DesktopKeys;
  oauthCallbackHub: OAuthCallbackHub;
}

/** The features that work with no window of their own. */
function headlessFeaturesOf(features: typeof mainFeatures): typeof mainFeatures {
  return features.filter((feature) => {
    const environments = feature.manifest.environments;
    if (environments && !environments.includes('headless')) {
      return false;
    }

    return !feature.manifest.requiresWindow;
  });
}

/** Everything the server makes once, for all of its users. */
async function bootProcess(
  options: BootCoreOptions,
  paths: AppPaths,
  shutdown: Shutdown,
  { managedProviders, turnKeys, desktopKeys, oauthCallbackHub }: ServerKeys
): Promise<ProcessScope> {
  const { platform } = options;
  // What was saved before there were users is the local user's, and so is the set-up of a new database.
  const library = await runAsOwner(LOCAL_OWNER_ID, async () => {
    const opened = await openLibrary(paths, shutdown, options.database, options.databaseUrl, options.blobUrl);
    await opened.projects.ready();

    return opened;
  });
  const models = createProcessModels(paths, shutdown, library, {
    cipher: platform.cipher,
    openExternal: (url) => void platform.openExternal(url),
    providers: desktopKeys ? [...managedProviders, ...desktopKeys.providers] : managedProviders,
    // A chat's model and variant are the ones its lent key came with, read in the chat the call is made for.
    lent: desktopKeys && {
      sessionModel: () => turnKeys.modelOf(getCurrentThreadId()),
      sessionVariant: (model) => turnKeys.variantOf(getCurrentThreadId(), model)
    }
  });
  if (desktopKeys) {
    shutdown.add('desktop keys', () => {
      turnKeys.clear();
      desktopKeys.clearCache();
    });
  }

  for (const provider of managedProviders) {
    shutdown.add(`managed-provider:${provider.meta.id}`, () => provider.clearCache());
  }

  const stores = createProcessStores(paths, models, { blobs: options.blobs, blobUrl: options.blobUrl, limits: () => options.storageLimits ?? {} });
  const extensions = createProcessExtensions({
    isPackaged: platform.isPackaged,
    appPath: options.appPath ?? process.cwd(),
    openExternal: (url) => void platform.openExternal(url),
    oauthCallbackUrl: connectorCallbackUrl(options.publicUrl),
    oauthCallbackHub
  });
  const services = createServices(models, shutdown, { paths, policy: options.gitPolicy }, (title, body) => platform.notify(title(), body));
  const agentState = await openAgentState(
    { models, stores, services, features: headlessFeaturesOf(mainFeatures), hasLocalCompute: options.hasLocalCompute },
    shutdown
  );

  return {
    paths,
    mainFeatures,
    models,
    stores,
    extensions,
    services,
    sessions: createSessions(models),
    agentState,
    openFiles: userFilesInDatabase(paths, models, stores)
  };
}

function capabilitiesOf(features: typeof mainFeatures, isByokAllowed: boolean): HostCapability[] {
  return [
    ...new Set<HostCapability>([
      'livestreamBrowser',
      ...(isByokAllowed ? (['byok'] as const) : []),
      ...features.flatMap((feature) => feature.manifest.hostCapabilities ?? [])
    ])
  ].filter((capability) => capability !== 'nativeBrowser');
}

/** Every channel the local user's container has, answered by the container of whoever calls. */
function createServerHandlers(
  containers: UserContainers<ServerUserContainer>,
  local: ServerUserContainer,
  platform: HostPlatform,
  capabilities: HostCapability[]
): CoreRuntime['handlers'] {
  const handlers: CoreRuntime['handlers'] = Object.fromEntries(
    Object.keys(local.handlers).map((channel) => [
      channel,
      async (senderId: string, ...args: unknown[]) => containers.use(currentOwnerId(), (container) => container.handlers[channel](senderId, ...args))
    ])
  );
  // Expose lightweight server health ping and environment metadata alongside all real IPC channels. These are nobody's.
  handlers['server:ping'] = () => ({ ok: true, surface: platform.surface, version: platform.appVersion });
  handlers['app:ready'] = () => undefined;
  handlers['app:environment'] = () => ({
    surface: platform.surface,
    platform: 'server',
    capabilities,
    appVersion: platform.appVersion
  });

  return handlers;
}

/**
 * Boots the full Mempengy Work engine in plain Node.js with zero Electron imports.
 * Skips desktop-only features (`environments: ['desktop']` or `requiresWindow: true`).
 */
export async function bootCore(options: BootCoreOptions): Promise<CoreRuntime> {
  // A server has many users: work with no user behind it fails, at start-up too, instead of becoming the local user's.
  setMissingOwnerPolicy('refuse');
  const { dataDir, platform, events } = options;
  const cacheDir = options.cacheDir ?? join(dataDir, 'cache');
  const paths = appPaths(dataDir, cacheDir);

  for (const dir of [paths.history, paths.config, paths.user, paths.workspaces, paths.cache]) {
    mkdirSync(dir, { recursive: true });
  }

  setEventHub(events);
  initializeOAuthThemeTokens(loadOAuthThemeCss(options.appPath));

  const shutdown = new Shutdown();
  const managedProviders = options.providersFile ? await loadManagedModels(options.providersFile) : [];
  const turnKeys = new TurnKeys();
  const desktopKeys = options.allowByok ? new DesktopKeys(turnKeys) : undefined;
  const oauthCallbackHub = new OAuthCallbackHub();
  const processScope = await bootProcess(options, paths, shutdown, { managedProviders, turnKeys, desktopKeys, oauthCallbackHub });
  const { models, stores, services } = processScope;

  const headlessFeatures = headlessFeaturesOf(mainFeatures);
  const server: ServerUserParts = {
    processScope,
    managedProviders,
    desktopKeys,
    access: desktopKeys
      ? chatAccessFor(turnKeys, {
          lastModelOf: (threadId) => models.threads.cached(threadId)?.model,
          isLentModel: (model) => desktopKeys.isDesktopModel(model)
        })
      : undefined,
    sinkFor: nodeSinkRegistry(),
    events,
    platform,
    headlessFeatures,
    hasLocalCompute: options.hasLocalCompute,
    sharedFolders: options.sharedFolders
  };

  const containers = new UserContainers<ServerUserContainer>((ownerId) => runAsOwner(ownerId, () => openServerUser(server, ownerId)), {
    idleMs: IDLE_CLOSE_MS,
    keptOpen: [LOCAL_OWNER_ID]
  });
  routeToUsers(processScope, containers, shutdown);
  // Added last, so that users close first: what they are built on is still there.
  shutdown.add('users', () => containers.closeAll(), CLOSE_USERS_TIMEOUT_MS);
  // The local user's is opened now: it gives the list of channels, and a broken set-up is heard of at start.
  const local = await containers.of(LOCAL_OWNER_ID);

  const capabilities = capabilitiesOf(headlessFeatures, !!desktopKeys);
  const handlers = createServerHandlers(containers, local, platform, capabilities);

  return {
    handlers,
    capabilities,
    blobs: stores.blobs,
    handleFrameRequest: async (pathname, search) => containers.use(currentOwnerId(), (container) => container.frames.handleRequest(pathname, search)),
    locateWorkspaceFile: async (path, threadId) => containers.use(currentOwnerId(), (container) => container.locateWorkspaceFile(path, threadId)),
    handleOAuthCallback: (url) => oauthCallbackHub.handleCallback(url),
    desktopKeys,
    compute: services.runtimes,
    provisioning: services.provisioning,
    isReady: () => isDatabaseReady(models.appDb),
    clearModelAuthorizations: () => managedProviders.forEach((provider) => provider.clearCache()),
    shutdown: async () => {
      await shutdown.run();
      setEventHub(null);
    }
  };
}
