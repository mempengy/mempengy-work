import { execFile } from 'node:child_process';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';

/** macOS keeps it outside the PATH of an app opened from the Finder. */
const LSOF = process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof';
const TCP_LISTEN_STATE = '0A';
const SOCKET_LINK = /^socket:\[(\d+)\]$/;
const NUMERIC_PID = /^\d+$/;

export interface Listener {
  port: number;
  processGroup: number;
}

/** The listeners in `lsof -Fgn` output: a `g` line starts a process's group, and each `n` line is one of its sockets. */
export function parseListeners(output: string): Listener[] {
  const listeners: Listener[] = [];
  let processGroup = 0;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) {
      processGroup = 0;
    } else if (line.startsWith('g')) {
      processGroup = Number(line.slice(1));
    } else if (line.startsWith('n')) {
      const port = Number(line.slice(line.lastIndexOf(':') + 1));
      if (port) {
        listeners.push({ port, processGroup });
      }
    }
  }

  return listeners;
}

/** Listening TCP sockets from a Linux `/proc/net/tcp` or `/proc/net/tcp6` table, keyed by socket inode. */
export function parseProcNetTcp(table: string): Map<string, number> {
  const sockets = new Map<string, number>();
  const lines = table.split('\n');
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      continue;
    }

    const columns = trimmed.split(/\s+/);
    if (columns.length < 10 || columns[3].toUpperCase() !== TCP_LISTEN_STATE) {
      continue;
    }

    const localAddress = columns[1];
    const colonIndex = localAddress.lastIndexOf(':');
    if (colonIndex === -1) {
      continue;
    }

    const port = Number.parseInt(localAddress.slice(colonIndex + 1), 16);
    const inode = columns[9];
    if (port > 0 && inode && inode !== '0') {
      sockets.set(inode, port);
    }
  }

  return sockets;
}

/** The process group (field 5) from a Linux `/proc/<pid>/stat` line. */
export function parseProcProcessGroup(stat: string): number {
  const closeParen = stat.lastIndexOf(')');
  if (closeParen === -1) {
    return 0;
  }

  const fields = stat
    .slice(closeParen + 1)
    .trim()
    .split(/\s+/);
  const processGroup = Number(fields[2]);

  return Number.isFinite(processGroup) && processGroup > 0 ? processGroup : 0;
}

/**
 * Every TCP listener in a Linux `/proc` tree. Unmatched listening sockets (for instance, owned by another user whose
 * descriptor table cannot be read) are recorded with process group 0 so `portsOwnedBy` never treats them as a job's.
 */
export async function listProcListeners(procRoot = '/proc'): Promise<Listener[]> {
  const [tcpTable, tcp6Table] = await Promise.all([
    readFile(join(procRoot, 'net', 'tcp'), 'utf8').catch(() => ''),
    readFile(join(procRoot, 'net', 'tcp6'), 'utf8').catch(() => '')
  ]);

  const sockets = parseProcNetTcp(tcpTable);
  for (const [inode, port] of parseProcNetTcp(tcp6Table)) {
    sockets.set(inode, port);
  }

  if (sockets.size === 0) {
    return [];
  }

  const entries = await readdir(procRoot).catch(() => [] as string[]);
  const pids = entries.filter((entry) => NUMERIC_PID.test(entry));
  const listeners: Listener[] = [];
  const matchedInodes = new Set<string>();

  await Promise.all(
    pids.map(async (pid) => {
      const descriptorDir = join(procRoot, pid, 'fd');
      const descriptors = await readdir(descriptorDir).catch(() => null);
      if (!descriptors) {
        return;
      }

      const ownedInodes: string[] = [];
      await Promise.all(
        descriptors.map(async (descriptor) => {
          const target = await readlink(join(descriptorDir, descriptor)).catch(() => '');
          const match = SOCKET_LINK.exec(target);
          if (match && sockets.has(match[1])) {
            ownedInodes.push(match[1]);
          }
        })
      );

      if (ownedInodes.length === 0) {
        return;
      }

      const stat = await readFile(join(procRoot, pid, 'stat'), 'utf8').catch(() => '');
      const processGroup = parseProcProcessGroup(stat);
      for (const inode of ownedInodes) {
        matchedInodes.add(inode);
        const port = sockets.get(inode);
        if (port) {
          listeners.push({ port, processGroup });
        }
      }
    })
  );

  for (const [inode, port] of sockets) {
    if (!matchedInodes.has(inode)) {
      listeners.push({ port, processGroup: 0 });
    }
  }

  return listeners;
}

/** Every TCP listener this user can see. On Linux reads `/proc` directly; elsewhere uses `lsof`. */
export function listTcpListeners(): Promise<Listener[]> {
  if (process.platform === 'linux') {
    return listProcListeners();
  }

  return new Promise((resolve) => {
    execFile(LSOF, ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fgn'], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (_error, stdout) =>
      resolve(parseListeners(String(stdout)))
    );
  });
}

/** The ports on which every listener belongs to one of the groups: a port shared with any other process is not theirs. */
export function portsOwnedBy(listeners: Listener[], processGroups: ReadonlySet<number>): Set<number> {
  const owned = new Set<number>();
  const shared = new Set<number>();
  for (const { port, processGroup } of listeners) {
    (processGroups.has(processGroup) ? owned : shared).add(port);
  }

  return new Set([...owned].filter((port) => !shared.has(port)));
}
