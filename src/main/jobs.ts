import { randomUUID } from 'node:crypto';
import type { JobEvent, JobInfo } from '../shared/ipc';
import { withPipefail } from './sandbox/pipefail';
import { DEFAULT_SANDBOX_SETTINGS, SandboxManager, scrubbedEnv, type SandboxCallOptions, type SandboxHandle, type SandboxSettings } from './sandbox';

const KEEP = 1024 * 1024; // output kept per job: the last 1 MB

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
    const handle = this.sandbox.spawn({ command: withPipefail(command), cwd, env: scrubbedEnv() }, cwd, sandboxSettings, opts.call);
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
    // oxlint-disable-next-line id-denylist -- the job record's property name
    const job: Job = { info: jobInfo, handle, buf: Buffer.alloc(0), dropped: 0, reported: false };
    this.jobs.set(id, job);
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
    };

    handle.onOutput(add);
    const end = (status: JobInfo['status'], code: number | null) => {
      if (jobInfo.status !== 'running') {
        return;
      }

      jobInfo.status = job.killRequested ? 'killed' : status;
      jobInfo.exitCode = code;
      jobInfo.endedAt = Date.now();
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
