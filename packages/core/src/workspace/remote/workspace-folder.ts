import { existsSync, mkdirSync } from 'node:fs';
import { isAbsolute, parse } from 'node:path';

/**
 * The folder a call is about, when it is one the compute side should make. The server names a project's folder by a path of its own
 * (under its data folder), which does not exist on the computer that runs the commands: spawning in a missing folder fails with a
 * misleading "spawn /bin/sh ENOENT". So an absolute folder that is missing is made first. Where it cannot be made (no permission on a
 * laptop's root, say) nothing is hidden: the call then fails and says so.
 */
/** Folders the kernel owns: making one inside them never works, and Node's recursive `mkdir` can spin there for ever. */
const KERNEL_FOLDERS = /^\/(proc|sys|dev)(\/|$)/;

export function ensureWorkspaceFolder(folder: unknown): void {
  if (typeof folder !== 'string' || !isAbsolute(folder) || folder === parse(folder).root || KERNEL_FOLDERS.test(folder) || existsSync(folder)) {
    return;
  }

  try {
    mkdirSync(folder, { recursive: true });
  } catch {
    // The call reports the real problem.
  }
}

/** The folder a call runs in, for the calls that run or read in one: a command (`exec.execute`, `jobs.start`) or a files call. */
export function folderOfCall(operation: string, args: unknown[], scope: { workspace?: string } | undefined): unknown {
  if (operation === 'exec.execute' || operation === 'jobs.start') {
    return args[1];
  }

  return operation.startsWith('files.') ? scope?.workspace : undefined;
}
