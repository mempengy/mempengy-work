import { execFile } from 'node:child_process';

/** macOS keeps it outside the PATH of an app opened from the Finder. */
const LSOF = process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof';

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

/** Every TCP listener this user can see. None where `lsof` is missing, so nothing is then taken to be a job's. */
export function listTcpListeners(): Promise<Listener[]> {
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
