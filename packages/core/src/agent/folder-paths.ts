import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { workspaceOf as wsOf } from './tools/tool-helpers';
import { assertWritable, foldersOf, rootFor } from './roots';

// Real paths for a folder on this machine, for the code that has to open them itself (features, scripts). The agent's file tools do not use
// these: they reach files through the workspace, which confines them wherever the folder is.

/** A path the agent gave, made safe: inside the workspace after links are followed. */
export function inWorkspace(workspace: string, path: string): string {
  if (!workspace) {
    throw new Error('No folder is open.');
  }

  const root = realpathSync(workspace);
  const absolute = resolve(root, isAbsolute(path) && !path.startsWith(root) ? `.${path}` : path);
  const relativePath = relative(root, absolute);
  if (relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error('That path is outside the folder you are working in.');
  }

  // Follow links on the part that exists, so a link inside the folder cannot lead out of it.
  let probe = absolute;
  while (!existsSync(probe) && probe !== root) {
    probe = dirname(probe);
  }

  const real = realpathSync(probe);
  const backPath = relative(root, real);
  if (backPath.startsWith('..') || isAbsolute(backPath)) {
    throw new Error('That path is outside the folder you are working in.');
  }

  return absolute;
}

/** `inWorkspace` for a call: in the main folder or an added one. `write` refuses a folder the chat may only read. */
export function inFolders(config: Parameters<typeof wsOf>[0], path: string, write = false): string {
  const placement = rootFor(wsOf(config), foldersOf(config), path);
  if (write) {
    assertWritable(config, placement.added);
  }

  return inWorkspace(placement.root, placement.path);
}
