import { getCurrentThreadId } from '@mempengy/core/agent/providers/thread-context';
import { DesktopKeys } from './byok';
import { chatAccessFor, TurnKeys } from './turn-keys';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainFeatures } from '@mempengy/features/main';
import { CONTRIB_EVENT } from '@mempengy/shared/contrib';
import type { HostCapability } from '@mempengy/shared/places';
import { connectorCallbackUrl, OAuthCallbackHub } from '@mempengy/core/agent/mcp-auth';
import { createAgent } from '@mempengy/core/boot/agent';
import { Installations } from '@mempengy/core/boot/installations';
import { createExtensions } from '@mempengy/core/boot/extensions';
import { createHeadlessHandlers } from '@mempengy/core/boot/handlers';
import { openLibrary, type LibraryBackend } from '@mempengy/core/boot/library';
import { createModels } from '@mempengy/core/boot/models';
import { createRuns, createSessions, type Runs } from '@mempengy/core/boot/runs';
import type { ComputeEndpoint } from '@mempengy/core/workspace/remote';
import type { ComputeProvisioning } from '@mempengy/core/provisioning/service';
import type { EgressPolicy } from '@mempengy/core/git-egress/egress';
import { createServices } from '@mempengy/core/boot/services';
import { createStores } from '@mempengy/core/boot/stores';
import { currentOwnerId } from '@mempengy/core/ownership';
import type { StorageLimits } from '@mempengy/core/blob-quota';
import { createHeadlessFrameServer } from '@mempengy/core/frame-scheme';
import { initializeOAuthThemeTokens } from '@mempengy/core/oauth-page';
import { appPaths } from '@mempengy/core/paths';
import { isDatabaseReady, type BlobStore } from '@mempengy/core/storage';
import type { EventHub, HostPlatform } from '@mempengy/core/platform/types';
import { setEventHub } from '@mempengy/core/push';
import type { SessionStore } from '@mempengy/core/sessions';
import { Shutdown } from '@mempengy/core/shutdown';
import { WorkspaceFiles } from '@mempengy/core/workspace-files';
import { theme } from '@mempengy/themes/active';
import { cloneRemoteRepo, isRemoteGitUrl, provisionCloudFolder } from './cloud-workspace';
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

function wrapDesktopKeySettingsHandlers(
  handlers: CoreRuntime['handlers'],
  desktopKeys: DesktopKeys,
  getPublicSettings: () => ReturnType<DesktopKeys['publicSettings']>
) {
  const wrap = (channel: 'settings:update' | 'settings:setVariant' | 'settings:selectModelVariant', handle: (...args: unknown[]) => boolean) => {
    const base = handlers[channel];
    handlers[channel] = (senderId, ...args) => {
      if (!handle(...args)) {
        base(senderId, ...args);
      }

      return desktopKeys.publicSettings(getPublicSettings());
    };
  };

  wrap('settings:update', (patch) => desktopKeys.select(patch as Parameters<DesktopKeys['select']>[0]));
  wrap('settings:setVariant', (model, variant) => desktopKeys.setVariant(model as string, variant as string));
  wrap('settings:selectModelVariant', (model, variant) => desktopKeys.selectVariant(model as string, variant as string));
}

/**
 * Boots the full Mempengy Work engine in plain Node.js with zero Electron imports.
 * Skips desktop-only features (`environments: ['desktop']` or `requiresWindow: true`).
 */
export async function bootCore(options: BootCoreOptions): Promise<CoreRuntime> {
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
  const library = await openLibrary(paths, shutdown, options.database, options.databaseUrl, options.blobUrl);
  const frames = createHeadlessFrameServer();
  const stores = createStores(paths, library, library.projects, {
    frames,
    blobs: options.blobs,
    blobUrl: options.blobUrl,
    limits: () => options.storageLimits ?? {}
  });
  const installations = options.hasLocalCompute === false ? new Installations(library.appDb, stores.rootBlobs.scope('installations'), paths) : undefined;
  await installations?.restore();
  const models = createModels(paths, shutdown, library, mainFeatures, {
    cipher: platform.cipher,
    openExternal: (url) => void platform.openExternal(url),
    providers: desktopKeys ? [...managedProviders, ...desktopKeys.providers] : managedProviders
  });
  if (desktopKeys) {
    // A chat's model and variant are the ones its lent key came with, read in the chat the call is made for.
    models.settings.sessionModel = () => turnKeys.modelOf(getCurrentThreadId());
    models.settings.sessionVariant = (model) => turnKeys.variantOf(getCurrentThreadId(), model);
    shutdown.add('desktop keys', () => {
      turnKeys.clear();
      desktopKeys.clearCache();
    });
  }

  for (const provider of managedProviders) {
    models.settings.setProviderModels(provider.meta.id, await provider.listModels());
    shutdown.add(`managed-provider:${provider.meta.id}`, () => provider.clearCache());
  }

  const oauthCallbackHub = new OAuthCallbackHub();
  const oauthCallbackUrl = connectorCallbackUrl(options.publicUrl);
  const extensions = createExtensions(paths, models, shutdown, {
    isPackaged: platform.isPackaged,
    appPath: options.appPath ?? process.cwd(),
    openExternal: (url) => void platform.openExternal(url),
    oauthCallbackUrl,
    oauthCallbackHub,
    isServer: !!installations
  });
  const services = createServices(models, shutdown, { paths, policy: options.gitPolicy }, (title, body) => platform.notify(title(), body));

  const headlessFeatures = mainFeatures.filter((feature) => {
    const envs = feature.manifest.environments;
    if (envs && !envs.includes('headless')) {
      return false;
    }

    return !feature.manifest.requiresWindow;
  });

  // oxlint-disable-next-line prefer-const -- referenced by agent callbacks before assignment
  let runs: Runs | undefined;
  // oxlint-disable-next-line prefer-const -- referenced by chat tools before assignment
  let sessions: SessionStore | undefined;

  const agent = await createAgent({
    mainFeatures,
    paths,
    models,
    stores,
    extensions,
    services,
    startRun: (id, text) => runs!.runs.start(id, text),
    stopRun: (id) => runs!.runs.stop(id),
    canWake: (id) => runs!.runs.canWake(id),
    sessionStatus: (id) => sessions?.statusOf(id) ?? null,
    shutdown,
    hasLocalCompute: options.hasLocalCompute,
    installations,
    platform: {
      featureList: headlessFeatures,
      windowOfSender: () => undefined,
      send: (event) => events.broadcast(CONTRIB_EVENT, event),
      notifyWhenAway: (title, body) => platform.notify(title(), body),
      openExternal: (url) => void platform.openExternal(url)
    }
  });

  sessions = createSessions({ models, stores, extensions, agent: agent.agent, features: agent.features });
  const access = desktopKeys
    ? chatAccessFor(turnKeys, { lastModelOf: (threadId) => models.threads.cached(threadId)?.model, isLentModel: (model) => desktopKeys.isDesktopModel(model) })
    : undefined;
  runs = createRuns({ paths, models, stores, services, agent, sessions, access });

  const handlers = await createHeadlessHandlers({
    paths,
    models,
    stores,
    extensions,
    services,
    agent,
    sessions,
    runs,
    appVersion: platform.appVersion
  });

  if (desktopKeys) {
    wrapDesktopKeySettingsHandlers(handlers, desktopKeys, () => models.settings.public());
  }

  const getSettings = handlers['settings:get'];
  const activate = handlers['projects:activate'];
  handlers['projects:activate'] = async (senderId, ...args) => {
    const result = await activate(senderId, ...args);

    return desktopKeys ? desktopKeys.publicSettings(models.settings.public()) : result;
  };

  handlers['settings:get'] = async (senderId, ...args) => {
    for (const provider of managedProviders) {
      const available = await provider.listModels();
      const current = models.settings
        .public()
        .models.filter((model) => model.provider === provider.meta.id)
        .map(({ id, name, contextWindow, modalities }) => ({ id, name, contextWindow, modalities }));
      const normalized = available.map(({ id, name, contextWindow, modalities }) => ({ id, name, contextWindow, modalities }));
      if (JSON.stringify(current) !== JSON.stringify(normalized)) {
        models.settings.setProviderModels(provider.meta.id, available);
      }
    }

    return desktopKeys ? desktopKeys.publicSettings(models.settings.public()) : getSettings(senderId, ...args);
  };

  if (installations) {
    delete handlers['compute:join'];
    for (const [channel, handler] of Object.entries(handlers)) {
      if (/^(settings|skills|plugins|profile|instructions|workspace):/.test(channel)) {
        handlers[channel] = async (sender, ...args) => {
          const result = await handler(sender, ...args);
          if (!/:(get|list|read|state|staged|inspect|previewGithub)$/.test(channel)) {
            await installations.save();
          }
          return result;
        };
      }
    }
  }

  const managedIds = new Set(managedProviders.map((provider) => provider.meta.id));
  if (desktopKeys) {
    managedIds.add(desktopKeys.meta.id);
  }

  for (const channel of ['settings:setKey', 'settings:clearKey', 'providers:startDeviceAuth']) {
    const handler = handlers[channel];
    handlers[channel] = (senderId, provider, ...args) => {
      if (managedIds.has(String(provider))) {
        throw new Error('This provider is managed by the server.');
      }

      return handler(senderId, provider, ...args);
    };
  }

  const capabilities: HostCapability[] = [
    ...new Set<HostCapability>([
      'livestreamBrowser',
      ...(desktopKeys ? (['byok'] as const) : []),
      ...headlessFeatures.flatMap((feature) => feature.manifest.hostCapabilities ?? [])
    ])
  ].filter((capability) => capability !== 'nativeBrowser');

  const workspaceFiles = new WorkspaceFiles({
    projects: stores.projects,
    snapshots: runs.snapshots,
    workspace: agent.workspace,
    openFolder: () => models.settings.workspace
  });

  // Cloud projects: auto-provision a cloud folder for Work projects, and clone remote Git URLs for Code projects.
  const isOnComputer = (workspaceId: unknown) =>
    !!installations || !!stores.projects.computer.rootOf(currentOwnerId(), typeof workspaceId === 'string' ? workspaceId : '');
  const workspaceOfProject = async (projectId: unknown) => (await stores.projects.getProject(String(projectId)))?.workspaceId ?? '';
  const baseCreateProject = handlers['projects:create'];
  handlers['projects:create'] = async (senderId, workspaceId, name, instructions, folderPath, mode, extraFolders) => {
    const projectMode = mode === 'code' ? 'code' : 'work';
    let resolvedFolder = typeof folderPath === 'string' && folderPath.trim() ? folderPath.trim() : null;
    if (isOnComputer(workspaceId)) {
      // The files are on the person's computer: a project with no folder gets one there, and a repository is cloned there.
      if (projectMode === 'code' && isRemoteGitUrl(resolvedFolder)) {
        resolvedFolder = ((await handlers['compute:clone'](senderId, resolvedFolder, workspaceId)) as { folder: string }).folder;
      }
    } else if (projectMode === 'work' && !resolvedFolder) {
      resolvedFolder = provisionCloudFolder(paths.workspaces, String(name ?? 'project'));
    } else if (projectMode === 'code' && isRemoteGitUrl(resolvedFolder)) {
      resolvedFolder = await cloneRemoteRepo(paths.workspaces, String(name ?? 'project'), resolvedFolder);
    }

    return baseCreateProject(senderId, workspaceId, name, instructions, resolvedFolder, projectMode, extraFolders);
  };

  const baseUpdateProject = handlers['projects:update'];
  handlers['projects:update'] = async (senderId, projectId, patch) => {
    if (patch && typeof patch === 'object' && 'folderPath' in patch) {
      const candidate = (patch as { folderPath?: unknown; name?: unknown }).folderPath;
      if (typeof candidate === 'string' && isRemoteGitUrl(candidate) && isOnComputer(await workspaceOfProject(projectId))) {
        const cloned = ((await handlers['compute:clone'](senderId, candidate, await workspaceOfProject(projectId))) as { folder: string }).folder;

        return baseUpdateProject(senderId, projectId, { ...(patch as Record<string, unknown>), folderPath: cloned });
      }

      if (!installations && typeof candidate === 'string' && isRemoteGitUrl(candidate)) {
        const cloned = await cloneRemoteRepo(paths.workspaces, String((patch as { name?: unknown }).name ?? projectId), candidate);

        return baseUpdateProject(senderId, projectId, { ...(patch as Record<string, unknown>), folderPath: cloned });
      }
    }

    return baseUpdateProject(senderId, projectId, patch);
  };

  // Expose lightweight server health ping and environment metadata alongside all real IPC channels.
  handlers['server:ping'] = () => ({ ok: true, surface: platform.surface, version: platform.appVersion });
  handlers['app:ready'] = () => undefined;
  handlers['app:library'] = async () => ({ tree: await library.projects.tree(), page: await library.threads.page(0, 50) });
  handlers['app:environment'] = () => ({
    surface: platform.surface,
    platform: 'server',
    capabilities,
    appVersion: platform.appVersion
  });

  return {
    handlers,
    capabilities,
    blobs: stores.blobs,
    handleFrameRequest: frames.handleRequest,
    locateWorkspaceFile: (path, threadId) => workspaceFiles.locate(path, threadId),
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
