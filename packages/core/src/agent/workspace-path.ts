import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

/**
 * Turns a path the agent gave (virtual `/src/a.ts` or relative `src/a.ts`) into a real path inside the workspace, or throws.
 * Symlinks are followed before the check, so a link cannot lead out; `.git` is refused because the file tools never touch it.
 */
export function inWorkspace(workspace: string, given: string, opts: { allowGit?: boolean } = {}): string {
  const rel = given.replace(/^\/+/, '');
  const abs = resolve(workspace, rel || '.');
  const root = realpathSync(workspace);
  let real = abs;
  try {
    real = realpathSync(abs);
  } catch {
    // A file that does not exist yet: its folder must be inside, which the lexical check below covers.
  }

  const inside = (path: string, base: string) => {
    const rest = relative(base, path);

    return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest));
  };

  if (!inside(abs, resolve(workspace)) || !inside(real, root)) {
    throw new Error(`'${given}' is outside the workspace.`);
  }

  if (!opts.allowGit && relative(root, real).split(sep)[0] === '.git') {
    throw new Error(`'${given}' is inside .git, which the tools do not touch.`);
  }

  return abs;
}

/** The workspace-relative form of a real path, for messages and for passing to search. */
export const relativeTo = (workspace: string, abs: string): string => relative(resolve(workspace), abs) || '.';
