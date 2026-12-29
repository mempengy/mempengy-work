import { createMiddleware } from 'langchain';
import { resolve, sep } from 'node:path';
import { localContext, type WorkspaceContext } from '../workspace';

const FILE_TOOLS = new Set(['ls', 'read_file', 'write_file', 'edit_file', 'glob', 'grep', 'delete']);
const PATH_ARGUMENTS = ['file_path', 'path'] as const;

/**
 * Turns the path a model gave a file tool into the virtual form the backend wants (`/src/a.ts`, rooted at the workspace):
 * the workspace's real path is stripped, relative and `./` paths get a leading `/`, and `..` is resolved when it stays inside.
 * A path inside an added folder is returned as it is, because those folders are mounted at their real paths.
 * Returns the path unchanged when it cannot be mapped (it escapes the workspace), so the normal refusal still applies.
 * `realWorkspace` is the workspace's real path, which only the machine that has the folder can say.
 */
export function normalizeFilePath(workspace: string, realWorkspace: string, folders: string[], given: string): string {
  if (!given) {
    return given;
  }

  const roots = [workspace, realWorkspace];
  const isAddedFolderPath = folders.some((folder) => given === folder || given.startsWith(folder + sep));
  if (isAddedFolderPath) {
    return given;
  }

  let relative = given;
  for (const root of roots) {
    if (given === root || given.startsWith(root + sep)) {
      relative = given.slice(root.length);
      break;
    }
  }

  // A `..` that would climb above the workspace root is left alone, so the normal refusal still applies.
  const kept: string[] = [];
  for (const part of relative.split('/')) {
    if (!part || part === '.') {
      continue;
    }

    if (part === '~') {
      return given;
    }

    if (part === '..') {
      if (!kept.length) {
        return given;
      }

      kept.pop();
    } else {
      kept.push(part);
    }
  }

  return `/${kept.join('/')}`;
}

/**
 * Models name files by their real path (`/Users/me/app/a.ts`), relative (`a.ts`) or with `..`; the file backend only takes
 * paths rooted at the workspace and answers anything else with an error that does not say what to use. This maps the common forms
 * so the call just works.
 */
export function normalizedFilePaths(workspace: string, folders: string[] = [], context: WorkspaceContext = localContext, hasContainerAccess = false) {
  let realWorkspace: Promise<string> | undefined;

  return createMiddleware({
    name: 'normalizedFilePaths',
    wrapToolCall: async (request, handler) => {
      const args = request.toolCall.args as Record<string, unknown> | undefined;
      if (!FILE_TOOLS.has(request.toolCall.name) || !args || typeof args !== 'object') {
        return handler(request);
      }

      realWorkspace ??= context.realPath(workspace);
      const real = await realWorkspace;
      const changed: Record<string, unknown> = {};
      for (const name of PATH_ARGUMENTS) {
        const value = args[name];
        if (typeof value === 'string') {
          const normalized = hasContainerAccess ? resolve(workspace, value) : normalizeFilePath(workspace, real, folders, value);
          if (normalized !== value) {
            changed[name] = normalized;
          }
        }
      }

      if (!Object.keys(changed).length) {
        return handler(request);
      }

      return handler({ ...request, toolCall: { ...request.toolCall, args: { ...args, ...changed } } });
    }
  });
}
