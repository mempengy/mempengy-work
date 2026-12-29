import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ownerDirectory } from './owned-stores';
import { currentOwnerId, LOCAL_OWNER_ID } from './ownership';
import type { AppPaths } from './paths';
import type { ToolSetup } from './sandbox';

/** Where shell commands find the user's skills. The local user's is where it always was; others' are beside it, not in it, since it is kept to what belongs there. */
export function skillCopyDirectory(paths: Pick<AppPaths, 'skillsMirror' | 'skillCopies'>, ownerId: string): string {
  return ownerId === LOCAL_OWNER_ID ? paths.skillsMirror : ownerDirectory(paths.skillCopies, ownerId);
}

/**
 * What every shell command gets for its workspace. `PENGY_SKILLS` points at the readable copy of the user's skills. A sandboxed
 * command also gets a `uv` cache of its own workspace: the default one is outside what it may write, and one inside the
 * workspace fails because `uv` makes `.git` files, which the sandbox refuses there. One per workspace, so a command in one
 * project cannot change the packages another installs. A sandboxed command of a server's user sees nothing of what other users have in
 * the folders they share.
 */
export function toolSetup(paths: Pick<AppPaths, 'cache' | 'skillsMirror' | 'skillCopies' | 'workspaces'>): (workspace: string) => ToolSetup {
  const uvRoot = join(paths.cache, 'uv');

  return (workspace) => {
    const uv = join(uvRoot, createHash('sha256').update(resolve(workspace)).digest('hex').slice(0, 16));
    mkdirSync(uv, { recursive: true });
    const ownerId = currentOwnerId();
    const skills = skillCopyDirectory(paths, ownerId);
    const others =
      ownerId === LOCAL_OWNER_ID
        ? undefined
        : { dirs: [paths.workspaces, paths.skillsMirror, paths.skillCopies, uvRoot], own: [ownerDirectory(paths.workspaces, ownerId), skills] };

    return { env: { PENGY_SKILLS: skills }, sandboxed: { env: { UV_CACHE_DIR: uv }, writePaths: [uv], ...(others ? { others } : {}) } };
  };
}
