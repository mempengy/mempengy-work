// What the server gives one user: their services, and the channels and pages that answer for them (docs/user-scopes.md).
import { CONTRIB_EVENT } from '@mempengy/shared/contrib';
import type { DataUsage } from '@mempengy/shared/ipc';
import type { MainFeature } from '@mempengy/core/contrib-host/types';
import { createHeadlessHandlers } from '@mempengy/core/boot/handlers';
import { createUserContainer, openUserScope, type AppUserContainer, type ProcessScope, type UserScope } from '@mempengy/core/boot/user';
import type { ChatAccess } from '@mempengy/core/chat-access';
import { findEarlierFolders, onlyFoldersIn } from '@mempengy/core/folder-access';
import { isRemoteGitUrl } from '@mempengy/core/git-remote';
import { createHeadlessFrameServer, type HeadlessFrameServer } from '@mempengy/core/frame-scheme';
import type { createHandlers } from '@mempengy/core/ipc';
import type { RemoteAnswer } from '@mempengy/core/ipc/remote-calls';
import { ownerDirectory } from '@mempengy/core/owned-stores';
import { currentOwnerId, LOCAL_OWNER_ID } from '@mempengy/core/ownership';
import type { EventHub, HostPlatform } from '@mempengy/core/platform/types';
import { ProjectStore } from '@mempengy/core/projects';
import type { Settings } from '@mempengy/core/settings';
import { WorkspaceFiles } from '@mempengy/core/workspace-files';
import { ComputeUnavailableError } from '@mempengy/core/workspace/remote';
import type { DesktopKeys } from './byok';
import { cloneRemoteRepo, provisionCloudFolder } from './cloud-workspace';
import type { loadManagedModels } from './managed-models';

type Handlers = AppUserContainer['handlers'];

export type ManagedProviders = Awaited<ReturnType<typeof loadManagedModels>>;

export interface ServerUserContainer extends AppUserContainer {
  /** The pages this user's features serve. */
  frames: HeadlessFrameServer;
  locateWorkspaceFile(path: string, threadId?: string): Promise<string | null>;
}

/** What every user's container on this server is made with. */
export interface ServerUserParts {
  processScope: ProcessScope;
  managedProviders: ManagedProviders;
  desktopKeys?: DesktopKeys;
  access?: ChatAccess;
  sinkFor: Parameters<typeof createHandlers>[1];
  events: EventHub;
  platform: HostPlatform;
  headlessFeatures: readonly MainFeature[];
  hasLocalCompute?: boolean;
  /** Folders of this machine that the operator lets every user work in. */
  sharedFolders?: readonly string[];
}

/**
 * The operator's models, as their providers list them now. Saved only when they differ from what the user's settings hold. With
 * `isOnlyFilling`, for a container opened with nobody signed in, a list the user already holds is left and a failure is not fatal.
 */
async function offerManagedModels(settings: Settings, managedProviders: ManagedProviders, { isOnlyFilling = false } = {}): Promise<void> {
  for (const provider of managedProviders) {
    const isHeld = settings.public().models.some((model) => model.provider === provider.meta.id);
    if (isOnlyFilling && isHeld) {
      continue;
    }

    const available = await provider.listModels().catch((error: unknown) => {
      if (!isOnlyFilling) {
        throw error;
      }

      console.warn(`[models] Could not list ${provider.meta.id} yet:`, error);

      return [];
    });
    if (isOnlyFilling && !available.length) {
      continue;
    }

    const current = settings
      .public()
      .models.filter((model) => model.provider === provider.meta.id)
      .map(({ id, name, contextWindow, modalities }) => ({ id, name, contextWindow, modalities }));
    const normalized = available.map(({ id, name, contextWindow, modalities }) => ({ id, name, contextWindow, modalities }));
    if (JSON.stringify(current) !== JSON.stringify(normalized)) {
      settings.setProviderModels(provider.meta.id, available);
    }
  }
}

function wrapDesktopKeySettingsHandlers(handlers: Handlers, desktopKeys: DesktopKeys, settings: Settings) {
  const wrap = (channel: 'settings:update' | 'settings:setVariant' | 'settings:selectModelVariant', handle: (...args: unknown[]) => boolean) => {
    const base = handlers[channel];
    handlers[channel] = async (senderId, ...args) => {
      if (!handle(...args)) {
        await base(senderId, ...args);
      }

      return desktopKeys.publicSettings(settings.public());
    };
  };

  wrap('settings:update', (patch) => desktopKeys.select(patch as Parameters<DesktopKeys['select']>[0]));
  wrap('settings:setVariant', (model, variant) => desktopKeys.setVariant(model as string, variant as string));
  wrap('settings:selectModelVariant', (model, variant) => desktopKeys.selectVariant(model as string, variant as string));
}

function wrapSettingsHandlers(handlers: Handlers, settings: Settings, { managedProviders, desktopKeys }: ServerUserParts) {
  if (desktopKeys) {
    wrapDesktopKeySettingsHandlers(handlers, desktopKeys, settings);
  }

  const activate = handlers['projects:activate'];
  handlers['projects:activate'] = async (senderId, ...args) => {
    const result = await activate(senderId, ...args);

    return desktopKeys ? desktopKeys.publicSettings(settings.public()) : result;
  };

  const getSettings = handlers['settings:get'];
  handlers['settings:get'] = async (senderId, ...args) => {
    await offerManagedModels(settings, managedProviders);

    return desktopKeys ? desktopKeys.publicSettings(settings.public()) : getSettings(senderId, ...args);
  };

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
}

/** Cloud projects: auto-provision a cloud folder for Work projects, and clone remote Git URLs for Code projects. */
function wrapCloudProjectHandlers(handlers: Handlers, { ownerId, parts: { paths, stores } }: UserScope) {
  const workspacesDir = ownerDirectory(paths.workspaces, ownerId);
  const isOnComputer = (workspaceId: unknown) => !!stores.projects.computer.rootOf(currentOwnerId(), typeof workspaceId === 'string' ? workspaceId : '');
  const workspaceOfProject = async (projectId: unknown) => {
    const project = await stores.projects.getProject(String(projectId));

    return project?.workspaceId ?? '';
  };

  const baseCreateProject = handlers['projects:create'];
  handlers['projects:create'] = async (senderId, ...args) => {
    const [workspaceId, name, instructions, folderPath, mode, extraFolders] = args;
    const projectMode = mode === 'code' ? 'code' : 'work';
    let resolvedFolder = typeof folderPath === 'string' && folderPath.trim() ? folderPath.trim() : null;
    if (isOnComputer(workspaceId)) {
      // The files are on the person's computer: a project with no folder gets one there, and a repository is cloned there.
      if (projectMode === 'code' && isRemoteGitUrl(resolvedFolder)) {
        const clone = (await handlers['compute:clone'](senderId, resolvedFolder, workspaceId)) as { folder: string };
        resolvedFolder = clone.folder;
      }
    } else if (!stores.projects.computer.canFilesBeHere) {
      // No computer is connected, and none of anyone's files are kept here: the computer that connects makes the folder of a Work project.
      if (isRemoteGitUrl(resolvedFolder)) {
        throw new ComputeUnavailableError();
      }
    } else if (projectMode === 'work' && !resolvedFolder) {
      resolvedFolder = provisionCloudFolder(workspacesDir, String(name ?? 'project'));
    } else if (projectMode === 'code' && isRemoteGitUrl(resolvedFolder)) {
      resolvedFolder = await cloneRemoteRepo(workspacesDir, String(name ?? 'project'), resolvedFolder);
    }

    return baseCreateProject(senderId, workspaceId, name, instructions, resolvedFolder, projectMode, extraFolders);
  };

  const baseUpdateProject = handlers['projects:update'];
  handlers['projects:update'] = async (senderId, projectId, patch) => {
    if (patch && typeof patch === 'object' && 'folderPath' in patch) {
      const candidate = (patch as { folderPath?: unknown; name?: unknown }).folderPath;
      if (typeof candidate === 'string' && isRemoteGitUrl(candidate) && isOnComputer(await workspaceOfProject(projectId))) {
        const clone = (await handlers['compute:clone'](senderId, candidate, await workspaceOfProject(projectId))) as { folder: string };
        const cloned = clone.folder;

        return baseUpdateProject(senderId, projectId, { ...(patch as Record<string, unknown>), folderPath: cloned });
      }

      if (typeof candidate === 'string' && isRemoteGitUrl(candidate)) {
        if (!stores.projects.computer.canFilesBeHere) {
          throw new ComputeUnavailableError();
        }

        const cloned = await cloneRemoteRepo(workspacesDir, String((patch as { name?: unknown }).name ?? projectId), candidate);

        return baseUpdateProject(senderId, projectId, { ...(patch as Record<string, unknown>), folderPath: cloned });
      }
    }

    return baseUpdateProject(senderId, projectId, patch);
  };
}

/**
 * Clearing and resetting delete everyone's data at the next start, and the data readout measures everyone's folders: only the one user
 * of a server that has one may do that. Anyone else is told what they have stored themselves.
 */
function keepToOwnData(handlers: Handlers, { ownerId, parts: { stores } }: UserScope) {
  if (ownerId === LOCAL_OWNER_ID) {
    return;
  }

  const readUsage = handlers['data:usage'];
  handlers['data:usage'] = async (senderId, ...args) => {
    const usage = (await readUsage(senderId, ...args)) as DataUsage;

    return { ...usage, history: await stores.rootBlobs.size(), workspaces: 0 };
  };

  for (const channel of ['data:clear', 'data:reset']) {
    handlers[channel] = () => {
      throw new Error('This would delete the data of everyone on this server.');
    };
  }
}

async function buildServerContainer(server: ServerUserParts, scope: UserScope, frames: HeadlessFrameServer): Promise<ServerUserContainer> {
  const { models, stores, agent, runs } = scope.parts;
  const remoteAnswers: RemoteAnswer[] = [];
  const handlers = await createHeadlessHandlers(scope.parts, { sinkFor: server.sinkFor, remoteAnswers });
  wrapSettingsHandlers(handlers, models.settings, server);
  wrapCloudProjectHandlers(handlers, scope);
  keepToOwnData(handlers, scope);
  handlers['app:library'] = async () => ({ tree: await stores.projects.tree(), page: await models.threads.page(0, 50) });
  const workspaceFiles = new WorkspaceFiles({
    projects: stores.projects,
    snapshots: runs.snapshots,
    workspace: agent.workspace,
    openFolder: () => stores.projects.usableFolder(models.settings.workspace)
  });

  return {
    ...createUserContainer(scope, handlers, remoteAnswers),
    frames,
    locateWorkspaceFile: (path, threadId) => workspaceFiles.locate(path, threadId)
  };
}

/** Makes one user's container. Call it as that user. */
export async function openServerUser(server: ServerUserParts, ownerId: string): Promise<ServerUserContainer> {
  const { processScope, events, platform } = server;
  const { paths, models } = processScope;
  const ownDir = ownerDirectory(paths.workspaces, ownerId);
  const allowed =
    ownerId === LOCAL_OWNER_ID ? undefined : [ownDir, ...(server.sharedFolders ?? []), ...(await findEarlierFolders(models.appDb, paths.workspaces))];
  const frames = createHeadlessFrameServer();
  const scope = await openUserScope(processScope, ownerId, {
    // `openLibrary` has seeded the database already, as the local user.
    projects: new ProjectStore(models.appData.projects, paths.workspaces, [paths.root, paths.cache], {
      isSeeding: false,
      ownDir,
      mayUse: allowed && onlyFoldersIn(allowed)
    }),
    frames,
    // An authorizer is only asked about a signed-in user with their own claims, which `settings:get` has.
    prepareSettings: (settings) => offerManagedModels(settings, server.managedProviders, { isOnlyFilling: ownerId !== LOCAL_OWNER_ID }),
    access: server.access,
    hasLocalCompute: server.hasLocalCompute,
    appVersion: platform.appVersion,
    agentPlatform: {
      featureList: server.headlessFeatures,
      windowOfSender: () => undefined,
      send: (event) => events.broadcast(CONTRIB_EVENT, event),
      notifyWhenAway: (title, body) => platform.notify(title(), body),
      openExternal: (url) => void platform.openExternal(url)
    }
  });
  try {
    return await buildServerContainer(server, scope, frames);
  } catch (error) {
    await scope.close();
    throw error;
  }
}
