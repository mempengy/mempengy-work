import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { executeShellCommand, spawnShellHandle } from './local';
import type { ExecRequest, ExecResult, SandboxHandle, SandboxPolicy, SandboxProvider } from './types';

/**
 * Runs inside the sandbox, as its first program, when commands may reach the registry proxy but nothing else. The sandbox has no network of
 * its own, so this listens on the proxy's port on the sandbox's own loopback and passes each connection to the unix socket that the proxy
 * also listens on, then runs the command. It exits with the command's status.
 */
const REGISTRY_RELAY = `
const net = require('net'), os = require('os'), cp = require('child_process');
const [port, socket, ...command] = process.argv.slice(1);
delete process.env.ELECTRON_RUN_AS_NODE;
net.createServer((client) => {
  const upstream = net.connect(socket);
  client.pipe(upstream); upstream.pipe(client);
  client.on('error', () => upstream.destroy()); upstream.on('error', () => client.destroy());
}).listen(Number(port), '127.0.0.1', () => {
  const child = cp.spawn(command[0], command.slice(1), { stdio: 'inherit' });
  child.on('error', () => process.exit(127));
  child.on('exit', (code, signal) => process.exit(code ?? 128 + (os.constants.signals[signal] || 1)));
});
`;

const GIT_SCAN_DEPTH = 4;
const GIT_SCAN_LIMIT = 4000;

/** Every `.git` (a folder, or the file of a linked worktree) in a folder, deeper ones such as submodules too. Not into `node_modules`. */
export function findGitEntries(root: string): string[] {
  const found: string[] = [];
  let visited = 0;
  const walk = (folder: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (++visited > GIT_SCAN_LIMIT) {
        return;
      }

      if (entry.name === '.git') {
        found.push(join(folder, entry.name));
      } else if (entry.isDirectory() && depth < GIT_SCAN_DEPTH && entry.name !== 'node_modules') {
        walk(join(folder, entry.name), depth + 1);
      }
    }
  };

  walk(root, 0);

  return found;
}

/** Hides each path that exists: a folder behind an empty read-only tmpfs, a file behind `/dev/null`. One that is not there needs nothing. */
function hideArguments(paths: string[]): string[] {
  const args: string[] = [];
  for (const path of paths.map((denied) => resolve(denied)).filter((denied) => existsSync(denied))) {
    if (statSync(path).isDirectory()) {
      args.push('--tmpfs', path, '--remount-ro', path);
    } else {
      args.push('--ro-bind', '/dev/null', path);
    }
  }

  return args;
}

/** A folder of the command's own for temporary files, removed when it ends. */
function makeTemporaryDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-sb-'));

  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export interface BubblewrapPlan {
  args: string[];
  /** The environment the command needs on top of its own. */
  env: Record<string, string>;
}

/**
 * The bubblewrap arguments that confine one command: the whole filesystem read-only (so `/tmp` too: temporary files go in the folder given
 * as `temporaryDir`, which is the command's `TMPDIR`, as on macOS), a private `/dev` and `/proc`, the workspace and added folders writable with their git data read-only again, credential paths hidden, and no network unless the policy gives it.
 * The command is run as `sh -c command`, behind the registry relay when the policy allows that.
 */
export function buildBubblewrapPlan(policy: SandboxPolicy, command: string, temporaryDir: string, nodePath: string = process.execPath): BubblewrapPlan {
  const workspace = resolve(policy.workspace);
  const folders = (policy.folders ?? []).map((folder) => resolve(folder));
  const writable = [workspace, ...folders, resolve(temporaryDir), ...(policy.extraWritePaths ?? []).map((path) => resolve(path))];
  // No `--new-session`: the command is already started without a terminal in a process group of its own, and keeping it in that group
  // lets ending the group end everything the sandbox started, which the caller relies on when a job is stopped or runs out of time.
  const args = ['--unshare-user-try', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--die-with-parent'];
  args.push('--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc');
  const env: Record<string, string> = { TMPDIR: resolve(temporaryDir) };

  // Before the writable folders, which are put back on top of the emptied ones.
  const hidden = (policy.others?.dirs ?? []).map((dir) => resolve(dir)).filter((dir) => existsSync(dir));
  args.push(...hidden.flatMap((dir) => ['--tmpfs', dir]));
  if (hidden.length) {
    args.push(...policy.others!.own.map((path) => resolve(path)).flatMap((path) => (existsSync(path) ? ['--ro-bind', path, path] : [])));
  }

  for (const path of writable) {
    // Tool caches may not exist yet; the workspace must, and bubblewrap says so if not.
    if (!existsSync(path) && path !== workspace) {
      try {
        mkdirSync(path, { recursive: true });
      } catch {
        continue;
      }
    }

    args.push('--bind', path, path);
  }

  // The repository's own data is changed through the git tools, which run outside the sandbox: the same rule as the macOS profile.
  for (const folder of [workspace, ...folders]) {
    for (const entry of findGitEntries(folder)) {
      args.push('--ro-bind', entry, entry);
    }
  }

  args.push(...hidden.flatMap((dir) => ['--remount-ro', dir]), ...hideArguments(policy.denyReadPaths));

  const shell = ['/bin/sh', '-c', command];
  if (policy.network) {
    return { args: [...args, '--', ...shell], env };
  }

  args.push('--unshare-net');
  if (!policy.registryPort || !policy.registrySocket) {
    return { args: [...args, '--', ...shell], env };
  }

  args.push('--setenv', 'ELECTRON_RUN_AS_NODE', '1');

  return { args: [...args, '--', nodePath, '-e', REGISTRY_RELAY, String(policy.registryPort), policy.registrySocket, ...shell], env };
}

interface Availability {
  isAvailable: boolean;
  reason?: string;
}

/** Linux sandbox using bubblewrap (`bwrap`), which needs no privileges where the kernel allows unprivileged user namespaces. */
export class BubblewrapProvider implements SandboxProvider {
  readonly id = 'bubblewrap' as const;
  readonly label = 'Linux bubblewrap';
  readonly platforms: readonly NodeJS.Platform[] = ['linux'];
  readonly supportsNetworkControl = true;
  private availability?: Availability;

  constructor(private binary = 'bwrap') {}

  /** Runs the smallest command that needs everything a real one does, once. */
  private probe(): Availability {
    if (process.platform !== 'linux') {
      return { isAvailable: false, reason: 'bubblewrap runs on Linux only.' };
    }

    const result = spawnSync(
      this.binary,
      ['--unshare-user-try', '--unshare-pid', '--unshare-net', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '/bin/sh', '-c', 'true'],
      { encoding: 'utf8', timeout: 5000 }
    );
    if (result.error) {
      return { isAvailable: false, reason: 'bubblewrap (bwrap) is not installed.' };
    }

    if (result.status !== 0) {
      const said = (result.stderr || '').trim().split('\n')[0];

      return {
        isAvailable: false,
        reason: `bubblewrap is installed but cannot start a sandbox here (${said || `exit ${result.status}`}). Inside a container, allow unprivileged user namespaces, or use container isolation.`
      };
    }

    return { isAvailable: true };
  }

  private status(): Availability {
    this.availability ??= this.probe();

    return this.availability;
  }

  isAvailable(): boolean {
    return this.status().isAvailable;
  }

  /** Why it is not available, in a sentence an administrator can act on. */
  unavailableReason(): string | undefined {
    return this.status().reason;
  }

  execute(request: ExecRequest, policy: SandboxPolicy): Promise<ExecResult> {
    if (!this.isAvailable()) {
      return Promise.resolve({ output: `Error: ${this.unavailableReason()}`, exitCode: 1, truncated: false, sandboxed: false, blockedHint: 'sandbox' });
    }

    const temporary = makeTemporaryDir();
    const plan = buildBubblewrapPlan(policy, request.command, temporary.dir);

    return executeShellCommand({
      file: this.binary,
      args: plan.args,
      request: { ...request, env: { ...request.env, ...plan.env } },
      sandboxed: true,
      policy,
      onCleanup: temporary.cleanup
    });
  }

  spawn(request: ExecRequest, policy: SandboxPolicy): SandboxHandle {
    if (!this.isAvailable()) {
      throw new Error(this.unavailableReason());
    }

    const temporary = makeTemporaryDir();
    const plan = buildBubblewrapPlan(policy, request.command, temporary.dir);

    return spawnShellHandle({
      file: this.binary,
      args: plan.args,
      request: { ...request, env: { ...request.env, ...plan.env } },
      sandboxed: true,
      policy,
      onCleanup: temporary.cleanup
    });
  }
}
