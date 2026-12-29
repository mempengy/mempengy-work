import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { withJavaTmp } from './java-tmp';
import { executeShellCommand, spawnShellHandle } from './local';
import type { ExecRequest, ExecResult, SandboxHandle, SandboxPolicy, SandboxProvider } from './types';

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

function canonical(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

/** A path as literal text inside an SBPL regex. */
function escapeRegex(path: string): string {
  return escapeSbpl(path).replace(/[.*+?^${}()|[\]]/g, (character) => `\\${character}`);
}

function escapeSbpl(path: string): string {
  return path.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** Build a macOS Seatbelt (SBPL) profile confining writes to the workspace + temp dir and blocking sensitive reads/network. */
export function buildSeatbeltProfile(policy: SandboxPolicy, sandboxTmpDir: string): string {
  const workspace = canonical(policy.workspace);
  const temporaryDir = canonical(sandboxTmpDir);
  const folders = (policy.folders ?? []).map(canonical);
  const writePaths = [workspace, ...folders, temporaryDir, ...(policy.extraWritePaths ?? []).map(canonical)];
  const denyReads = policy.denyReadPaths.map(canonical);

  const lines: string[] = [
    '(version 1)',
    '(allow default)',
    // Deny all filesystem writes by default; allow only workspace, dedicated temp dir, and standard devices.
    '(deny file-write*)',
    ...writePaths.map((path) => `(allow file-write* (subpath "${escapeSbpl(path)}"))`),
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/urandom") (literal "/dev/dtracehelper") (literal "/dev/stdout") (literal "/dev/stderr"))',
    '(allow file-write* (regex #"^/dev/fd/"))'
  ];

  // The repository's own data is changed through the git tools, which run outside the sandbox and ask where they need to. A command
  // that could rewrite it here (reset --hard, a deleted branch, a planted hook) is undoable only by hand, so the sandbox keeps it read-only.
  // Both forms: a `.git` folder, and the `.git` file of a linked worktree. Folders of the same name deeper in the tree (submodules) too.
  for (const dir of [workspace, ...folders]) {
    lines.push(`(deny file-write* (subpath "${escapeSbpl(join(dir, '.git'))}"))`, `(deny file-write* (regex #"^${escapeRegex(dir)}/(.*/)?\\.git(/|$)"))`);
  }

  // Other users' parts of the shared folders. What comes later wins, so the user's own are allowed again after.
  if (policy.others) {
    const own = [...policy.others.own.map(canonical), workspace, ...folders, ...(policy.extraWritePaths ?? []).map(canonical)];
    lines.push(
      ...policy.others.dirs.map((path) => `(deny file-read* (subpath "${escapeSbpl(canonical(path))}"))`),
      ...own.map((path) => `(allow file-read* (subpath "${escapeSbpl(path)}"))`)
    );
  }

  // Deny reads and writes to sensitive credential directories and Mempengy's own private data (last matching rule wins).
  if (denyReads.length) {
    lines.push(...denyReads.map((path) => `(deny file-read* file-write* (subpath "${escapeSbpl(path)}"))`));
  }

  // Network is denied by default; allow only when explicitly enabled or approved for this command.
  if (!policy.network) {
    lines.push('(deny network*)');
    // Tools such as tsx talk to their own child processes over a unix socket in the temp dir; that never leaves this machine.
    lines.push(
      `(allow network-bind (local unix-socket (subpath "${escapeSbpl(temporaryDir)}")))`,
      `(allow network-inbound (local unix-socket (subpath "${escapeSbpl(temporaryDir)}")))`
    );
    // Seatbelt's "localhost" matches any address of this machine, so a listener can also be reached from the local network.
    if (policy.listen) {
      lines.push('(allow network-bind (local ip "localhost:*"))', '(allow network-inbound (local ip "localhost:*"))');
    }

    // The one way out: this machine's registry proxy, which decides which hosts may be reached.
    if (policy.registryPort) {
      lines.push(`(allow network-outbound (remote ip "localhost:${policy.registryPort}"))`);
    }
  }

  return lines.join('\n');
}

function makeSandboxTmp(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-sb-'));

  return {
    dir,
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // best effort
      }
    }
  };
}

/** macOS Seatbelt provider using /usr/bin/sandbox-exec. */
export class SeatbeltProvider implements SandboxProvider {
  readonly id = 'seatbelt' as const;
  readonly label = 'macOS Seatbelt';
  readonly platforms: readonly NodeJS.Platform[] = ['darwin'];
  readonly supportsNetworkControl = true;

  isAvailable(): boolean {
    return process.platform === 'darwin' && existsSync(SANDBOX_EXEC);
  }

  execute(request: ExecRequest, policy: SandboxPolicy): Promise<ExecResult> {
    if (!this.isAvailable()) {
      return Promise.resolve({
        output: 'Error: macOS sandbox-exec is unavailable on this system.',
        exitCode: 1,
        truncated: false,
        sandboxed: false,
        blockedHint: 'sandbox'
      });
    }

    const temporaryDir = makeSandboxTmp();
    const profile = buildSeatbeltProfile(policy, temporaryDir.dir);
    const env = withJavaTmp(request.command, { ...request.env, TMPDIR: temporaryDir.dir }, temporaryDir.dir);

    return executeShellCommand({
      file: SANDBOX_EXEC,
      args: ['-p', profile, '/bin/sh', '-c', request.command],
      request: { ...request, env },
      sandboxed: true,
      policy,
      onCleanup: temporaryDir.cleanup
    });
  }

  spawn(request: ExecRequest, policy: SandboxPolicy): SandboxHandle {
    if (!this.isAvailable()) {
      throw new Error('macOS sandbox-exec is unavailable on this system.');
    }

    const temporaryDir = makeSandboxTmp();
    const profile = buildSeatbeltProfile(policy, temporaryDir.dir);
    const env = withJavaTmp(request.command, { ...request.env, TMPDIR: temporaryDir.dir }, temporaryDir.dir);

    return spawnShellHandle({
      file: SANDBOX_EXEC,
      args: ['-p', profile, '/bin/sh', '-c', request.command],
      request: { ...request, env },
      sandboxed: true,
      policy,
      onCleanup: temporaryDir.cleanup
    });
  }
}
