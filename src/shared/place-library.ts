import type { ThreadRow, WorkspaceTree } from './ipc';
import { decodePlaceId, encodePlaceId } from './place-id';

/** Give every project, workspace and chat a distinct identity in the combined desktop library. */
export function scopeWorkspaceTree(placeId: string, tree: WorkspaceTree): WorkspaceTree {
  return scopeTreeWith((id) => encodePlaceId({ placeId, id }), tree);
}

export function scopeTreeWith(scope: (id: string) => string, tree: WorkspaceTree): WorkspaceTree {
  return {
    workspaces: tree.workspaces.map((workspace) => ({ ...workspace, id: scope(workspace.id) })),
    projects: tree.projects.map((project) => ({ ...project, id: scope(project.id), workspaceId: scope(project.workspaceId) }))
  };
}

export function scopeThread(placeId: string, thread: ThreadRow): ThreadRow {
  return scopeThreadWith((id) => encodePlaceId({ placeId, id }), thread);
}

export function scopeThreadWith(scopeId: (id: string) => string, thread: ThreadRow): ThreadRow {
  const scope = (id: string | null | undefined) => (id ? scopeId(id) : id);

  return {
    ...thread,
    id: scopeId(thread.id),
    workspaceId: scope(thread.workspaceId) ?? null,
    projectId: scope(thread.projectId) ?? null,
    ...(thread.parentId === undefined ? {} : { parentId: scope(thread.parentId) })
  };
}

/** Reject mixing two places in one operation instead of accidentally sending an ID to the wrong server. */
export function unwrapPlaceIds(values: readonly (string | null | undefined)[]): { placeId: string | null; ids: (string | null | undefined)[] } {
  let placeId: string | null = null;
  const ids = values.map((value) => {
    if (!value) {
      return value;
    }

    const decoded = decodePlaceId(value);
    if (!decoded) {
      if (placeId) {
        throw new Error('Cannot mix places in one operation');
      }

      return value;
    }

    if (placeId && placeId !== decoded.placeId) {
      throw new Error('Cannot mix places in one operation');
    }

    placeId = decoded.placeId;

    return decoded.id;
  });
  if (placeId && values.some((value) => value && !decodePlaceId(value))) {
    throw new Error('Cannot mix places in one operation');
  }

  return { placeId, ids };
}
