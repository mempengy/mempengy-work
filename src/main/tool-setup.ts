import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ToolSetup } from './sandbox';

/**
 * What every shell command gets for its workspace. `PENGY_SKILLS` points at the readable copy of the skills. A sandboxed
 * command also gets a `uv` cache of its own workspace: the default one is outside what it may write, and one inside the
 * workspace fails because `uv` makes `.git` files, which the sandbox refuses there. One per workspace, so a command in one
 * project cannot change the packages another installs.
 */
export function toolSetup(cacheRoot: string, skillsRoot: string): (workspace: string) => ToolSetup {
  return (workspace) => {
    const uv = join(cacheRoot, 'uv', createHash('sha256').update(resolve(workspace)).digest('hex').slice(0, 16));
    mkdirSync(uv, { recursive: true });

    return { env: { PENGY_SKILLS: skillsRoot }, sandboxed: { env: { UV_CACHE_DIR: uv }, writePaths: [uv] } };
  };
}
