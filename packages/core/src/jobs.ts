import { randomUUID } from 'node:crypto';
import type { JobEvent, JobInfo } from '@mempengy/shared/ipc';
import { isErrorLine, toLines } from '@mempengy/shared/job-log';
import { listTcpListeners, portsOwnedBy, type Listener } from './listening-ports';
import { withPipefail } from './sandbox/pipefail';
import {
  DEFAULT_SANDBOX_SETTINGS,
  SandboxManager,
  detectBlockedHint,
  scrubbedEnv,
  type SandboxCallOptions,
  type SandboxHandle,
  type SandboxSettings
} from './sandbox';

const KEEP = 1024 * 1024; // output kept per job: the last 1 MB
const PROGRESS_INTERVAL = 500; // how often a job that is printing says so
const LINE_SHOWN = 300;
/** How long one look at the machine's listeners answers for: a page asks for many files at once. */
const LISTENERS_KEPT_MS = 1000;

/** A port a dev server announces: "http://localhost:5173", "Listening on 0.0.0.0:8080", "listening on port 3000". The first one wins. */
export function detectPort(text: string): number | undefined {
  const clean = text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const match =
    /(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})\b/i.exec(clean) ??
    /\b(?:listening|running|started|serving)\b[^\n]{0,40}?\bport[ :]+(\d{2,5})\b/i.exec(clean);
  const port = match ? Number(match[1]) : 0;

  return port >= 1024 && port <= 65535 ? port : undefined;
}

const MAX_RUNNING = 8; // per chat: a dev server, a watcher, a build and a few test runs

interface Job {
  // oxlint-disable-next-line id-denylist -- a property of the job record, not renamed in a pure refactor
  info: JobInfo;
  handle: SandboxHandle;
  buf: Buffer;
  dropped: number; // bytes that fell off the front of the buffer
  reported: boolean; // the agent has been told it ended
  killRequested?: boolean;
  /** The sandbox does not let this job accept connections. */
  canNotListen: boolean;
}

export interface JobStartOptions {
  sandbox?: SandboxSettings;
  call?: SandboxCallOptions;
}

/**
 * Long shell commands the agent starts and checks later. Jobs belong to a chat, run in its folder through the
 * configured SandboxManager with a scrubbed environment, and die with the app: they do not survive a restart.
 */
export class JobManager {
  private jobs = new Map<string, Job>();
  private sandbox: SandboxManager;
  private listeners: { found: Promise<Listener[]>; at: number } | null = null;
  private endListeners = new Set<(job: JobInfo) => void>();

  constructor(
    private emit: (e: JobEvent) => void = () => {},
    sandbox?: SandboxManager
  ) {
    this.sandbox = sandbox ?? new SandboxManager();
  }

  /** Hears of every job that ends by itself: not of one the user or the agent stopped. */
  onEnd(listener: (job: JobInfo) => void) {
    this.endListeners.add(listener);
  }

  start(threadId: string, cwd: string, command: string, { name, ...opts }: { name?: string } & JobStartOptions = {}): JobInfo {
    if (this.list(threadId).filter((j) => j.status === 'running').length >= MAX_RUNNING) {
      throw new Error(`This chat already has ${MAX_RUNNING} jobs running. Stop one first.`);
    }

    const id = randomUUID().slice(0, 8);
    const sandboxSettings = opts.sandbox ?? DEFAULT_SANDBOX_SETTINGS;
    const handle = this.sandbox.spawn(
      { command: withPipefail(command), cwd, env: { ...scrubbedEnv(), PYTHONUNBUFFERED: '1' } },
      cwd,
      sandboxSettings,
      opts.call
    );
    const jobInfo: JobInfo = {
      id,
      threadId,
      command,
      name: (name ?? command).slice(0, 60),
      status: 'running',
      exitCode: null,
      startedAt: Date.now(),
      endedAt: null,
      bytes: 0,
      sandboxed: handle.sandboxed
    };
    const canNotListen = handle.sandboxed && !sandboxSettings.network && !opts.call?.network && !opts.call?.listen;
    // oxlint-disable-next-line id-denylist -- the job record's property name
    const job: Job = { info: jobInfo, handle, buf: Buffer.alloc(0), dropped: 0, reported: false, canNotListen };
    this.jobs.set(id, job);
    const progress = this.progressOf(job);
    const add = (chunk: Buffer) => {
      if (jobInfo.port === undefined) {
        const port = detectPort(chunk.toString('utf8'));
        if (port) {
          jobInfo.port = port;
          this.emit({ type: 'changed', job: { ...jobInfo } });
        }
      }

      job.buf = Buffer.concat([job.buf, chunk]);
      if (job.buf.length > KEEP) {
        job.dropped += job.buf.length - KEEP;
        job.buf = job.buf.subarray(job.buf.length - KEEP);
      }

      jobInfo.bytes = job.dropped + job.buf.length;
      progress.note(chunk.toString('utf8'));
    };

    handle.onOutput(add);
    const end = (status: JobInfo['status'], code: number | null) => {
      if (jobInfo.status !== 'running') {
        return;
      }

      this.listeners = null; // the job's ports are free for another program to take
      jobInfo.status = job.killRequested ? 'killed' : status;
      jobInfo.exitCode = code;
      jobInfo.endedAt = Date.now();
      progress.stop();
      this.emit({ type: 'changed', job: { ...jobInfo } });
      if (jobInfo.status !== 'killed') {
        this.endListeners.forEach((listener) => listener({ ...jobInfo }));
      }
    };

    handle.onError((e) => {
      add(Buffer.from(`\n${e.message}\n`));

      return end('failed', null);
    });
    handle.onClose((code) => end(code === 0 ? 'exited' : 'failed', code));
    this.emit({ type: 'started', job: { ...jobInfo } });

    return { ...jobInfo };
  }

  /** Keeps the job's latest and first error line, and says so now and then while it prints. */
  private progressOf(job: Job) {
    let unfinished = ''; // the line still being printed
    let timer: NodeJS.Timeout | undefined;

    return {
      note: (text: string) => {
        const printed = unfinished + text;
        unfinished = printed.slice(printed.lastIndexOf('\n') + 1).slice(-LINE_SHOWN * 4);
        const lines = toLines(printed);
        const latest = [...lines].reverse().find((line) => line.trim());
        job.info.lastLine = latest?.slice(0, LINE_SHOWN) ?? job.info.lastLine;
        job.info.errorLine ??= lines.find(isErrorLine)?.slice(0, LINE_SHOWN);
        job.info.lastOutputAt = Date.now();
        timer ??= setTimeout(() => {
          timer = undefined;
          this.emit({ type: 'changed', job: { ...job.info } });
        }, PROGRESS_INTERVAL);
        timer.unref();
      },
      stop: () => clearTimeout(timer)
    };
  }

  list(threadId: string): JobInfo[] {
    return [...this.jobs.values()].filter((j) => j.info.threadId === threadId).map((j) => ({ ...j.info }));
  }

  get(id: string): JobInfo | undefined {
    const j = this.jobs.get(id);

    return j && { ...j.info };
  }

  /** Output from byte offset `from` (counted from the start of the job). Bytes that fell off the buffer are skipped. */
  output(id: string, from = 0): { text: string; next: number; skipped: number } {
    const j = this.jobs.get(id);
    if (!j) {
      throw new Error('No such job.');
    }

    const start = Math.max(from, j.dropped);
    const text = j.buf.subarray(start - j.dropped).toString('utf8');

    return { text, next: j.dropped + j.buf.length, skipped: Math.max(0, j.dropped - from) };
  }

  /**
   * The ports that only this chat's running jobs listen on, asked of the system. Not read from what a job prints (as `detectPort`
   * does), which could name any port of the machine.
   */
  async listeningPorts(threadId: string): Promise<Set<number>> {
    const groups = new Set<number>();
    for (const job of this.jobs.values()) {
      if (job.info.threadId === threadId && job.info.status === 'running' && job.handle.pid) {
        groups.add(job.handle.pid);
      }
    }

    if (!groups.size) {
      return new Set();
    }

    if (!this.listeners || Date.now() - this.listeners.at > LISTENERS_KEPT_MS) {
      this.listeners = { found: listTcpListeners(), at: Date.now() };
    }

    return portsOwnedBy(await this.listeners.found, groups);
  }

  /** Whether the job printed a refusal to accept connections that the `listen` flag would lift. */
  isListenBlocked(id: string): boolean {
    const job = this.jobs.get(id);

    return (
      !!job?.canNotListen && detectBlockedHint(job.buf.subarray(-8192).toString('utf8'), 1, { workspace: '', network: false, denyReadPaths: [] }) === 'listen'
    );
  }

  /** Takes the ended jobs off the user's list. Their output stays for the agent. */
  clearFinished(threadId: string) {
    for (const j of this.jobs.values()) {
      if (j.info.threadId === threadId && j.info.status !== 'running' && !j.info.isCleared) {
        j.info.isCleared = true;
        this.emit({ type: 'changed', job: { ...j.info } });
      }
    }
  }

  kill(id: string) {
    const j = this.jobs.get(id);
    if (!j || j.info.status !== 'running') {
      return;
    }

    j.killRequested = true;
    this.signal(j, 'SIGTERM');
    setTimeout(() => j.info.status === 'running' && this.signal(j, 'SIGKILL'), 3000).unref();
  }

  private signal(j: Job, sig: NodeJS.Signals) {
    j.handle.kill(sig);
  }

  killThread(threadId: string) {
    for (const j of this.jobs.values()) {
      if (j.info.threadId === threadId) {
        this.kill(j.info.id);
      }
    }
  }

  /** Jobs of this chat that ended and the agent has not been told of. */
  finished(threadId: string): JobInfo[] {
    return [...this.jobs.values()].filter((j) => j.info.threadId === threadId && j.info.status !== 'running' && !j.reported).map((j) => ({ ...j.info }));
  }

  /** The agent has been told these ended: each is said once. */
  markTold(ids: string[]) {
    for (const id of ids) {
      const j = this.jobs.get(id);
      if (j) {
        j.reported = true;
      }
    }
  }

  running(): number {
    return [...this.jobs.values()].filter((j) => j.info.status === 'running').length;
  }

  killAll() {
    for (const j of this.jobs.values()) {
      if (j.info.status === 'running') {
        this.signal(j, 'SIGKILL');
      }
    }
  }
}
