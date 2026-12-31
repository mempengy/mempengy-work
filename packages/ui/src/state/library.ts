import { placeOf } from '@mempengy/shared/place-id';
import type { Place, PlaceLibrary } from '@mempengy/shared/places';
/** The chats and projects there are, and which of them is open. Most of the other files here build on this one; it needs only the settings. */
import { batch, computed, signal } from '@preact/signals-react';
import type { PermissionMode, ThreadMode } from '@mempengy/shared/events';
import type { ThreadRow, WorkspaceTree } from '@mempengy/shared/ipc';
import { api, currentPlace, hostCapabilities, invokeAtPlace } from '../api';
import { whenQuiet } from '../lib/idle';
import { store } from '@/lib/store';
import { guarded } from './notice';
import { lastSettingsOf, settings, setHostSettings } from './settings';
import { setFocusedPaneThread } from './pane-workspace';
import { readStoredPlace, writeStoredPlace } from './place-storage';
import { cloudCondition, isPlaceStale, loadedPlaces, markLoaded, markStale, onPlaceLoaded, onPlacesRemoved, placeStatus, trackPlaces } from './place-status';
import { syncWebUrl } from '../transport/web-url';

export const places = signal<Place[]>([]);
export const placeFilter = signal<string | null>(readStoredPlace('pengy.activePlace'));
export { cloudCondition, isPlaceStale, onPlaceLoaded, onPlacesRemoved, placeOf, placeStatus };

export function setActivePlace(placeId: string | null) {
  if (placeFilter.peek() !== placeId) {
    placeFilter.value = placeId;
    writeStoredPlace('pengy.activePlace', placeId);
  }
}

const treeRevisions = new Map<string | null, number>();
let revision = 0;

export function capabilitiesForPlace(place: string | null) {
  return place ? (places.peek().find((host) => host.id === place)?.capabilities ?? []) : null;
}

/** Name and offline status of the cloud that owns `scopedId` (or the active place), for calm error reporting. */
export function cloudErrorContext(scopedId?: string | null): { cloudName?: string; isCloudOffline: boolean } {
  const placeId = scopedId ? placeOf(scopedId) : (currentPlace.peek() ?? placeFilter.peek());
  if (!placeId) {
    return { isCloudOffline: false };
  }

  const host = places.peek().find((place) => place.id === placeId);
  const condition = cloudCondition(placeId);

  return {
    cloudName: host?.name,
    isCloudOffline: condition === 'offline' || condition === 'sign-in-required'
  };
}

export function workspaceForPlace(place: string | null) {
  const workspaces = fullTree.peek().workspaces.filter((workspace) => placeOf(workspace.id) === place);

  return workspaces.find((workspace) => workspace.id === activeWorkspaceId.peek())?.id ?? workspaces[0]?.id ?? null;
}

export interface WorkspaceTarget {
  placeId: string | null;
  workspaceId: string | null;
}

export function workspaceTarget(placeId: string | null, workspaceId: string | null = workspaceForPlace(placeId)): WorkspaceTarget {
  return { placeId, workspaceId };
}

const workspaceIndex = computed(() => {
  const tree = fullTree.value;
  const byProject = new Map(tree.projects.map((project) => [project.id, project.workspaceId]));
  const byId = new Set<string>();
  const firstByPlace = new Map<string | null, string>();
  for (const workspace of tree.workspaces) {
    byId.add(workspace.id);
    const place = placeOf(workspace.id);
    if (!firstByPlace.has(place)) {
      firstByPlace.set(place, workspace.id);
    }
  }

  return { byProject, byId, firstByPlace };
});

/** The same ownership rule drives the sidebar, navigation and workspace emptiness checks. */
export function threadWorkspace(thread: ThreadRow) {
  const { byProject, byId, firstByPlace } = workspaceIndex.value;
  const place = placeOf(thread.id);
  const workspaceId = byProject.get(thread.projectId ?? '') ?? thread.workspaceId;
  if (workspaceId && byId.has(workspaceId) && placeOf(workspaceId) === place) {
    return workspaceId;
  }

  return firstByPlace.get(place) ?? null;
}

/** Replace only the named host's slice, including when it has no workspaces. */
export function mergeTree(placeId: string | null, tree: WorkspaceTree) {
  const other = (item: { id: string }) => placeOf(item.id) !== placeId;
  if (tree.workspaces.some(other) || tree.projects.some((project) => other(project) || placeOf(project.workspaceId) !== placeId)) {
    throw new Error('Workspace tree belongs to another host');
  }

  treeRevisions.set(placeId, (treeRevisions.get(placeId) ?? 0) + 1);

  return {
    workspaces: [...fullTree.peek().workspaces.filter(other), ...tree.workspaces],
    projects: [...fullTree.peek().projects.filter(other), ...tree.projects]
  };
}

/** A connected cloud whose library has not arrived yet: what belongs to it can't be told missing. */
export function isPlaceLoading(placeId: string | null) {
  return !!placeId && places.peek().some((host) => host.id === placeId) && !loadedPlaces.has(placeId);
}

/** Reads one host's library again: this computer's chats and workspaces, or a single cloud's. The other clouds are not asked. */
export async function refreshPlace(placeId: string | null) {
  if (!placeId) {
    return refreshThreads(null);
  }

  const isConnected = () => places.peek().some((host) => host.id === placeId);
  if (window.pengy?.surface !== 'electron' || !isConnected()) {
    return;
  }

  const requestedTree = treeRevisions.get(placeId);
  const result = await api.places.library(placeId).catch((): PlaceLibrary => ({ placeId, error: 'Cloud is unavailable' }));
  if (!isConnected()) {
    return;
  }

  batch(() => {
    markStale([result]);
    if ('tree' in result) {
      markLoaded(placeId);
      allThreads.value = [...allThreads.peek().filter((item) => placeOf(item.id) !== placeId), ...result.threads];
      if (treeRevisions.get(placeId) === requestedTree) {
        showTree(mergeTree(placeId, result.tree));
      }
    }

    applyMode();
  });
}

export async function refreshPlaces() {
  if (window.pengy?.surface !== 'electron') {
    return;
  }

  const request = ++revision;
  const hosts = await api.places.list();
  if (request !== revision) {
    return;
  }

  places.value = hosts.map((host) => (placeStatus.peek()[host.id] === 'sign-in-required' ? { ...host, displayName: undefined, account: undefined } : host));
  hostCapabilities.value = capabilitiesForPlace(currentPlace.peek()) ?? hostCapabilities.peek();
  const isRemoved = (placeId: string | null) => !!placeId && !hosts.some((host) => host.id === placeId);
  if (isRemoved(placeFilter.peek()) || isRemoved(currentPlace.peek())) {
    // The host the user was on is gone, so everything about where they are goes back to this computer together.
    void moveTo({ placeId: null, workspaceId: workspaceForPlace(null), projectId: null });
  }

  trackPlaces(new Set(hosts.map((host) => host.id)));
  const requestedTrees = new Map(treeRevisions);
  const results = hosts.length ? await api.places.libraries() : [];
  if (request !== revision) {
    return;
  }

  const connected = new Set(hosts.map((host) => host.id));
  markStale(results);
  const keep = (item: { id: string }) => {
    const place = placeOf(item.id);

    return !place || connected.has(place);
  };

  batch(() => {
    allThreads.value = allThreads.peek().filter(keep);
    const tree = fullTree.peek();
    showTree({ workspaces: tree.workspaces.filter(keep), projects: tree.projects.filter(keep) });
    for (const result of results) {
      if (!('tree' in result) || !connected.has(result.placeId)) {
        continue;
      }

      const { placeId } = result;
      markLoaded(placeId);
      allThreads.value = [...allThreads.peek().filter((item) => placeOf(item.id) !== placeId), ...result.threads];
      if (treeRevisions.get(placeId) === requestedTrees.get(placeId)) {
        showTree(mergeTree(placeId, result.tree));
      }
    }

    applyMode();
  });
}

export const threads = signal<ThreadRow[]>([]);
export const activeId = signal<string | null>(null);
export const workspaceTree = signal<WorkspaceTree>({ workspaces: [], projects: [] });
export const activeWorkspaceId = signal<string | null>(store.get('pengy.activeWorkspaceId'));
export const activeProjectId = signal<string | null>(null);
/** The chats made from the new-chat page. They have no messages to wait for, so that page stays up until their first one. */
export const createdThreadIds = signal<ReadonlySet<string>>(new Set());

/** The app-wide mode. Work and code each have their own chats and projects; workspaces are shared. */
export const appMode = signal<ThreadMode>(store.get('pengy.appMode') === 'code' ? 'code' : 'work');

/**
 * Everything the app has, in every mode; `threads` and `workspaceTree` show only the current mode's. A split pane can show a chat
 * of the other mode, so what is drawn in a pane looks its chat up here.
 */
export const allThreads = signal<ThreadRow[]>([]);
export const fullTree = signal<WorkspaceTree>({ workspaces: [], projects: [] });
export const collapsedProjects = signal<Record<string, boolean>>(store.json('pengy.collapsedProjects', {}));

/** Remember which chat is open across reloads; an empty value means a new-chat draft. */
/** Whether this window is the one in use. The next start of the app opens where that one was, not where a window behind it went. */
const isWindowInUse = () => globalThis.document?.hasFocus?.() !== false;

export function setActiveThread(id: string | null) {
  activeId.value = id;
  if (isWindowInUse()) {
    store.set('pengy.activeThreadId', id ?? ''); // empty = the app closed on a new-chat draft
  }

  setFocusedPaneThread(id);
  syncWebUrl(threadById(id)?.projectId, id);
}

export function setActiveWorkspace(id: string | null) {
  activeWorkspaceId.value = id;
  store.set('pengy.activeWorkspaceId', id);
}

export function toggleProjectCollapsed(id: string) {
  const next = { ...collapsedProjects.value, [id]: !collapsedProjects.value[id] };
  collapsedProjects.value = next;
  store.set('pengy.collapsedProjects', JSON.stringify(next));
}

export const projectById = (id: string | null | undefined) => (id ? fullTree.value.projects.find((project) => project.id === id) : undefined);

export const threadById = (id: string | null | undefined) => (id ? allThreads.value.find((thread) => thread.id === id) : undefined);

export const activeThread = () => threadById(activeId.value);

/** The mode in force for the open chat; on the new-chat page, the default a new chat starts with. */
export const effectivePermission = (): PermissionMode => activeThread()?.permission ?? settings.value?.permissionMode ?? 'ask';

/** Shows the current mode's chats and projects. */
function applyMode() {
  threads.value = allThreads.value.filter((thread) => thread.mode === appMode.value);
  workspaceTree.value = { workspaces: fullTree.value.workspaces, projects: fullTree.value.projects.filter((project) => project.mode === appMode.value) };
}

export function showTree(full: WorkspaceTree) {
  fullTree.value = full;
  applyMode();
}

// A replacement (rename, creation, deletion or another window) invalidates in-flight pages.
let paging = false;
let loading = false;
let cancelPage: (() => void) | undefined;

function schedulePage() {
  cancelPage?.();
  cancelPage = whenQuiet((budget) => {
    cancelPage = undefined;
    const max = navigator.hardwareConcurrency <= 4 ? 150 : 350;
    void loadNextPage(Math.max(50, Math.min(max, Math.floor(budget * 12))));
  });
}

export function beginPaging() {
  paging = true;
  schedulePage();
}

export async function loadNextPage(size = 250) {
  if (!paging || loading) {
    return;
  }

  // Scrolling can request a page ahead of the idle callback.
  cancelPage?.();
  cancelPage = undefined;
  const current = allThreads.peek();
  loading = true;
  try {
    const page = await guarded(api.threads.page(current.filter((row) => !placeOf(row.id)).length, size));
    if (!page || allThreads.peek() !== current) {
      return;
    }

    const known = new Set(current.map((row) => row.id));
    if (page.rows.some((row) => known.has(row.id))) {
      // The sort order changed between requests.
      await guarded(refreshThreads());

      return;
    }

    allThreads.value = current.concat(page.rows);
    threads.value = threads.peek().concat(page.rows.filter((thread) => thread.mode === appMode.peek()));
    paging = page.more;
    if (paging) {
      schedulePage();
    }
  } finally {
    loading = false;
  }
}

// Actions that require a complete list can overtake the idle pages.
let completing: Promise<void> | undefined;

export function completeLibrary() {
  if (!paging) {
    return;
  }

  completing ??= refreshThreads().finally(() => {
    completing = undefined;
  });

  return completing;
}

/** Lists one host's chats again (this computer's unless a cloud is named); the other hosts' rows stay as they are. */
export async function refreshThreads(placeId: string | null = null) {
  if (placeId) {
    await refreshPlace(placeId);

    return;
  }

  const rows = await api.threads.list();
  allThreads.value = [...rows, ...allThreads.peek().filter((row) => placeOf(row.id))];
  paging = false;
  cancelPage?.();
  cancelPage = undefined;
  applyMode();
}

export function setAppModeSilently(mode: ThreadMode) {
  appMode.value = mode;
  if (isWindowInUse()) {
    store.set('pengy.appMode', mode);
  }

  applyMode();
}

export const baseName = (path: string | null) => (path ? (path.split(/[\\/]/).filter(Boolean).pop() ?? path) : null);

/** A file's path as people read it: an added folder's files start with that folder's name, not its full location. */
export const shortPath = (path: string) => {
  const folder = fullTree.value.projects.flatMap((project) => project.extraFolders).find((candidate) => path === candidate || path.startsWith(`${candidate}/`));

  return folder ? baseName(folder) + path.slice(folder.length) : path;
};

let activationRevision = 0;

/** Where the user is, always changed together. */
export interface Location {
  placeId: string | null;
  workspaceId: string | null;
  projectId: string | null;
}

/** The one place that moves the sidebar, the workspace, the open project and the host that calls go to. */
export async function moveTo(location: Location) {
  const { placeId, workspaceId, projectId } = location;
  const hasPlaceChanged = currentPlace.peek() !== placeId;
  batch(() => {
    setActivePlace(placeId);
    if (workspaceId !== activeWorkspaceId.peek()) {
      setActiveWorkspace(workspaceId);
    }

    activeProjectId.value = projectId;
    if (hasPlaceChanged) {
      // The host's last settings stand in until its own arrive, so switching between hosts does not blank the settings.
      settings.value = lastSettingsOf(placeId);
    }

    currentPlace.value = placeId;
    hostCapabilities.value = capabilitiesForPlace(placeId);
  });
  const request = ++activationRevision;
  const result = await guarded(invokeAtPlace(placeId, 'projects:activate', projectId));
  if (result && request === activationRevision && currentPlace.peek() === placeId && activeProjectId.peek() === projectId) {
    setHostSettings(result);
  }
}

/** Makes a project the open one (null: none): new chats start in it, and Settings and the skills list show its folder. A run always works in its own chat's folder. */
export async function setOpenProject(projectId: string | null, target?: WorkspaceTarget) {
  const owner = projectId ?? activeId.peek();
  const ownerPlace = owner ? placeOf(owner) : placeFilter.peek();
  const placeId = target ? target.placeId : ownerPlace;
  const workspaceId = projectById(projectId)?.workspaceId ?? target?.workspaceId ?? workspaceForPlace(placeId);
  await moveTo({ placeId, workspaceId, projectId });
}

/** The first chat in the same host and workspace as one that went away, so closing a chat never changes host. */
export function nextChatAfter(removed: WorkspaceTarget): ThreadRow | undefined {
  return threads.value.find((thread) => placeOf(thread.id) === removed.placeId && threadWorkspace(thread) === removed.workspaceId);
}
