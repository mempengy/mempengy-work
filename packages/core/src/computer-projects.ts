// Choosing and making a project's folder on the person's computer, for a server whose files are not on the server itself: browsing the
// computer's folders, and cloning a repository onto it.
import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import type { ComputerFolders } from '@mempengy/shared/ipc';
import { scrubbedEnv } from './sandbox';
import type { RuntimeRegistry } from './workspace/remote';
import type { RemoteRuntime } from './workspace/remote/client';

/** What the person gave to clone from: a web address or an ssh address, with nothing a shell or git would read as more. */
const REPOSITORY_ADDRESS = /^(?:https:\/\/|ssh:\/\/|git@)[A-Za-z0-9._~:/@%+=,-]+$/;
const CLONE_TIMEOUT_SEC = 900;

export interface ComputerProjectsDeps {
  runtimes: Pick<RuntimeRegistry, 'runtimeFor'>;
  /** Where the owner's computer keeps projects, or nothing when the files are on this server. */
  rootOf: (ownerId: string, workspaceId: string) => string | undefined;
  /** Starts a computer for the person when none is connected and the server can; resolves to a reason in words when it cannot. */
  ensureComputer: (ownerId: string, workspaceId: string) => Promise<string | null>;
}

/** The name a cloned repository gets: the last part of its address, kept to letters, digits and a few marks. */
export function cloneNameOf(address: string): string {
  const last = address.replace(/\/+$/, '').split(/[/:]/).pop() ?? '';

  return (
    last
      .replace(/\.git$/, '')
      .replace(/[^A-Za-z0-9._-]/g, '-')
      .replace(/^[.-]+/, '')
      .slice(0, 60) || 'repository'
  );
}

export class ComputerProjects {
  constructor(private readonly deps: ComputerProjectsDeps) {}

  /** The computer to ask, started if need be. Throws what the person should read when there is none. */
  private async computerOf(ownerId: string, workspaceId: string): Promise<RemoteRuntime> {
    const reason = await this.deps.ensureComputer(ownerId, workspaceId);
    const computer = this.deps.runtimes.runtimeFor(ownerId, workspaceId);
    if (!computer?.isConnected) {
      throw new Error(reason ?? 'No computer is connected. Join one in Settings first.');
    }

    return computer;
  }

  /** The folders inside `path` (the computer's project folder when none is given). Null when this server's files are its own. */
  async browse(ownerId: string, workspaceId: string, path?: string): Promise<ComputerFolders | null> {
    const root = this.deps.rootOf(ownerId, workspaceId);
    if (!root) {
      return null;
    }

    const computer = await this.computerOf(ownerId, workspaceId);
    const wanted = path && posix.isAbsolute(path) ? posix.normalize(path) : root;
    const listing = await computer.workspace.tree.folders(wanted);

    return { root, ...listing };
  }

  /** Clones the repository onto the computer, in a folder of its own under the project folder, and says where. */
  async clone(ownerId: string, workspaceId: string, address: string): Promise<{ folder: string }> {
    const trimmed = address.trim();
    if (!REPOSITORY_ADDRESS.test(trimmed) || trimmed.includes('..')) {
      throw new Error('Give the address of a repository: https://…, ssh://… or git@host:path.');
    }

    const root = this.deps.rootOf(ownerId, workspaceId);
    if (!root) {
      throw new Error('This server keeps projects on its own disk. Clone the repository there yourself and link its folder.');
    }

    const computer = await this.computerOf(ownerId, workspaceId);
    const folder = posix.join(root, 'repos', `${cloneNameOf(trimmed)}-${randomBytes(3).toString('hex')}`);
    const command = `mkdir -p '${posix.dirname(folder)}' && { git clone -- '${trimmed}' '${folder}' 2>&1 || { rm -rf '${folder}'; exit 1; }; }`;
    const result = await computer.workspace.exec.execute(
      { command, cwd: root, env: scrubbedEnv(), timeoutSec: CLONE_TIMEOUT_SEC },
      root,
      { enabled: true, network: true },
      { network: true, folders: [posix.dirname(folder)] }
    );
    if (result.exitCode !== 0) {
      throw new Error(`The repository could not be cloned: ${result.output.trim().split('\n').slice(-4).join(' ').slice(0, 400) || 'git failed'}`);
    }

    return { folder };
  }
}
