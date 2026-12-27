import { spawn, type ChildProcess } from 'node:child_process';
import type { BlockedHint, ExecRequest, ExecResult, SandboxHandle, SandboxPolicy, SandboxProvider } from './types';

const DEFAULT_TIMEOUT_SEC = 60;
const DEFAULT_MAX_OUTPUT = 100_000;
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

/** Strips ANSI escape codes, collapses `\r` progress overwrites, and keeps head (20%) + tail (80%) when over `maxChars`. */
export function shapeShellOutput(raw: string, maxChars: number): { text: string; truncated: boolean } {
  const cleaned = raw
    .replace(ANSI_RE, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      if (!line.includes('\r')) {
        return line;
      }

      const parts = line.split('\r').filter((part) => part.length > 0);

      return parts.length ? parts[parts.length - 1] : '';
    })
    .join('\n');
  if (cleaned.length <= maxChars) {
    return { text: cleaned, truncated: false };
  }

  const head = Math.floor(maxChars * 0.2);
  const tail = Math.max(0, maxChars - head);
  const dropped = cleaned.length - head - tail;
  const text = `${cleaned.slice(0, head)}\n\n... [${dropped.toLocaleString('en-US')} characters truncated from middle] ...\n\n${cleaned.slice(cleaned.length - tail)}`;

  return { text, truncated: true };
}

const NETWORK_SIGNS = [
  'temporary failure in name resolution',
  'could not resolve host',
  'getaddrinfo',
  'enotfound',
  'eai_again',
  'network is unreachable',
  'failed to connect',
  'econnrefused'
];

const isNetworkDenial = (lower: string): boolean =>
  NETWORK_SIGNS.some((sign) => lower.includes(sign)) ||
  (lower.includes('socket') && lower.includes('not permitted')) ||
  (lower.includes('connect') && lower.includes('operation not permitted'));

const isListenDenial = (lower: string): boolean => /\b(listen|bind)\b/.test(lower) && /\beperm\b|operation not permitted/.test(lower);

/** Where a path is hidden rather than refused (Linux), a read of it fails as "no such file" inside a path the sandbox hides. */
const isHiddenPathMissing = (lower: string, policy: SandboxPolicy): boolean =>
  lower.includes('no such file or directory') && policy.denyReadPaths.some((path) => path && lower.includes(path.toLowerCase()));

/** Detect common sandbox-denial signatures so the agent gets an actionable hint. */
export function detectBlockedHint(output: string, exitCode: number | null, policy: SandboxPolicy): BlockedHint | undefined {
  if (exitCode === 0) {
    return undefined;
  }

  const lower = output.toLowerCase();
  // Asked first: the trace of a refused `bind` also reads like a refused connection.
  if (!policy.network && !policy.listen && isListenDenial(lower)) {
    return 'listen';
  }

  if (!policy.network && isNetworkDenial(lower)) {
    return 'network';
  }

  if (lower.includes('operation not permitted') || lower.includes('eperm') || lower.includes('read-only file system') || isHiddenPathMissing(lower, policy)) {
    return 'filesystem';
  }

  return lower.includes('sandbox-exec:') || lower.includes('bwrap:') ? 'sandbox' : undefined;
}

export function killProcessGroup(pid: number | undefined, fallback: (sig: NodeJS.Signals) => boolean, sig: NodeJS.Signals) {
  try {
    if (pid) {
      process.kill(-pid, sig);
    } else {
      fallback(sig);
    }
  } catch {
    try {
      fallback(sig);
    } catch {
      // already exited
    }
  }
}

/** One program to run for a request: what to start, whether it is inside a sandbox, and what to tidy up after. */
export interface ShellRun {
  file: string;
  args: string[];
  request: ExecRequest;
  sandboxed: boolean;
  policy: SandboxPolicy;
  onCleanup?: () => void;
}

export function spawnShellHandle({ file, args, request, sandboxed, policy, onCleanup }: ShellRun): SandboxHandle {
  const proc = spawn(file, args, {
    cwd: request.cwd,
    env: request.env,
    detached: true,
    stdio: [request.interactive ? 'pipe' : 'ignore', 'pipe', 'pipe']
  });
  const stdoutCbs: ((chunk: Buffer) => void)[] = [];
  const outputCbs: ((chunk: Buffer) => void)[] = [];
  const errorCbs: ((err: Error) => void)[] = [];
  const closeCbs: ((exitCode: number | null, blockedHint?: BlockedHint) => void)[] = [];
  let closed = false;
  let tail = '';
  const remember = (chunk: Buffer) => {
    tail = (tail + chunk.toString('utf8')).slice(-8192);
    for (const cb of outputCbs) {
      cb(chunk);
    }
  };

  const finish = (code: number | null) => {
    if (closed) {
      return;
    }

    closed = true;
    onCleanup?.();
    const hint = sandboxed ? detectBlockedHint(tail, code, policy) : undefined;
    for (const cb of closeCbs) {
      cb(code, hint);
    }
  };

  proc.stdout?.on('data', remember);
  proc.stdout?.on('data', (chunk: Buffer) => stdoutCbs.forEach((cb) => cb(chunk)));
  proc.stderr?.on('data', remember);
  proc.stdin?.on('error', () => {}); // the process ended while we were writing
  proc.on('error', (err) => {
    for (const cb of errorCbs) {
      cb(err);
    }

    finish(null);
  });
  proc.on('close', (code) => finish(code));

  return {
    sandboxed,
    pid: proc.pid,
    onOutput: (cb) => outputCbs.push(cb),
    onStdout: (cb) => stdoutCbs.push(cb),
    write: (input) => void proc.stdin?.write(input),
    onError: (cb) => errorCbs.push(cb),
    onClose: (cb) => closeCbs.push(cb),
    kill: (sig: NodeJS.Signals = 'SIGTERM') => killProcessGroup(proc.pid, (signal) => proc.kill(signal), sig)
  };
}

/** Ends a command's processes when its time runs out or its run is stopped. Returns what stops watching. */
function endOnLimit(proc: ChildProcess, { timeoutSec, signal, onTimeout }: { timeoutSec: number; signal?: AbortSignal; onTimeout: () => void }) {
  const stop = () => {
    killProcessGroup(proc.pid, (name) => proc.kill(name), 'SIGTERM');
    setTimeout(() => killProcessGroup(proc.pid, (name) => proc.kill(name), 'SIGKILL'), 3000).unref();
  };

  const timer = setTimeout(() => {
    onTimeout();
    stop();
  }, timeoutSec * 1000);
  if (signal?.aborted) {
    stop();
  } else {
    signal?.addEventListener('abort', stop, { once: true });
  }

  return () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  };
}

export function executeShellCommand({ file, args, request, sandboxed, policy, onCleanup }: ShellRun): Promise<ExecResult> {
  const timeoutSec = request.timeoutSec ?? DEFAULT_TIMEOUT_SEC;
  const maxBytes = request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const proc = spawn(file, args, {
      cwd: request.cwd,
      env: request.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const unwatch = endOnLimit(proc, { timeoutSec, signal: request.signal, onTimeout: () => (timedOut = true) });

    const done = (result: ExecResult) => {
      if (settled) {
        return;
      }

      settled = true;
      unwatch();
      onCleanup?.();
      resolve(result);
    };

    proc.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    proc.on('error', (err) => {
      const output = `Error: ${err.message}`;
      done({ output, exitCode: 1, truncated: false, sandboxed, blockedHint: sandboxed ? detectBlockedHint(output, 1, policy) : undefined });
    });
    proc.on('close', (code) => {
      const parts: string[] = [];
      if (stdout) {
        parts.push(stdout);
      }

      if (stderr) {
        parts.push(
          stderr
            .split('\n')
            .filter((line, i, lines) => line || i < lines.length - 1)
            .map((line) => `[stderr] ${line}`)
            .join('\n')
        );
      }

      if (timedOut) {
        parts.push(`[Command timed out after ${timeoutSec}s]`);
      }

      const shaped = shapeShellOutput(parts.join('\n'), maxBytes);
      const output = shaped.text;
      const truncated = shaped.truncated;
      const exitCode = timedOut ? null : code;
      done({
        output: output || '(no output)',
        exitCode,
        truncated,
        sandboxed,
        blockedHint: sandboxed ? detectBlockedHint(output, exitCode, policy) : undefined
      });
    });
  });
}

/** Direct host execution. Used only when sandboxing is turned off or the user approves an unsandboxed command. */
export class LocalUnsandboxedProvider implements SandboxProvider {
  readonly id = 'off' as const;
  readonly label = 'Unsandboxed (host)';
  readonly platforms: readonly NodeJS.Platform[] = ['darwin', 'linux', 'win32'];
  readonly supportsNetworkControl = false;

  isAvailable(): boolean {
    return true;
  }

  execute(request: ExecRequest, policy: SandboxPolicy): Promise<ExecResult> {
    return executeShellCommand({ file: '/bin/sh', args: ['-c', request.command], request, sandboxed: false, policy });
  }

  spawn(request: ExecRequest, policy: SandboxPolicy): SandboxHandle {
    return spawnShellHandle({ file: '/bin/sh', args: ['-c', request.command], request, sandboxed: false, policy });
  }
}
