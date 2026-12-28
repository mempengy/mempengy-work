// What a compute runtime is: the local workspace of the machine it runs on, served over one outbound connection to a control plane.
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ComputeEgress } from '../../git-egress/compute-egress';
import { JobManager } from '../../jobs';
import { SandboxManager } from '../../sandbox';
import { SearchService } from '../../search';
import { SnapshotStore } from '../../snapshots';
import { createLocalWorkspace } from '../local';
import { ComputeRuntime } from './server';
import { dialControl, type DialOptions } from './socket';

export interface StartComputeOptions extends Omit<DialOptions, 'url'> {
  /** The control plane's address, `https://hub.example.com`. The channel is `/api/compute` on it. */
  hubUrl: string;
  /** Where this runtime keeps what it needs (turn snapshots). Created if missing. */
  dataDir: string;
  runtimeId?: string;
  /** Where projects live on this computer (PENGY_WORKSPACE_ROOT). Default: `workspace` in the data folder. */
  workspaceRoot?: string;
  /** Stops this computer after this long with nothing asked of it and no job running. Without it, it runs until stopped. */
  idleExitMs?: number;
  /** What to do when idle for that long. Default: exit the process, as a started computer does so its container or pod ends. */
  onIdle?: () => void;
}

/** The file in a computer's data folder that holds the key it was given when it joined. */
export const CREDENTIAL_FILE = 'credential';

/** The channel's address on a control plane: the same host, `wss` for `https`. */
export function computeUrlOf(hubUrl: string): string {
  const url = new URL('/api/compute', hubUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';

  return url.toString();
}

/** The runtime of this machine: its local workspace, and the jobs it runs, reported to whoever is connected. */
export function createComputeRuntime(options: Pick<StartComputeOptions, 'dataDir' | 'runtimeId' | 'workspaceRoot'>): {
  runtime: ComputeRuntime;
  jobs: JobManager;
} {
  mkdirSync(options.dataDir, { recursive: true });
  // The computer's own key to the server is not for the commands it runs.
  const egress = new ComputeEgress(join(options.dataDir, 'egress'));
  const sandbox = new SandboxManager({ denyReadPaths: [join(options.dataDir, CREDENTIAL_FILE)], egress });
  // What happens to a job is told to the server as it happens, so its panel, its notices and the agent's notes work as for its own jobs.
  const push: { current: ComputeRuntime | null } = { current: null };
  const jobs = new JobManager((event) => push.current?.push('jobs', { job: event.job, reported: jobs.isReported(event.job.id) }), sandbox);
  const workspace = createLocalWorkspace({ sandbox, jobs, search: new SearchService(), snapshots: new SnapshotStore(join(options.dataDir, 'snapshots')) });
  const runtime = new ComputeRuntime(workspace, {
    runtimeId: options.runtimeId ?? randomUUID(),
    workspaceRoot: resolve(options.workspaceRoot || process.env['PENGY_WORKSPACE_ROOT'] || join(options.dataDir, 'workspace')),
    egress,
    snapshot: () => [{ channel: 'jobs-snapshot', payload: { jobs: jobs.snapshot() } }]
  });
  push.current = runtime;
  // The agent was told of a job through a request; the server's copy learns it from here.
  const markTold = workspace.jobs.markTold.bind(workspace.jobs);
  workspace.jobs.markTold = async (ids) => {
    await markTold(ids);
    for (const id of ids) {
      const job = jobs.get(id);
      if (job) {
        runtime.push('jobs', { job, reported: true });
      }
    }
  };

  return { runtime, jobs };
}

/** Ends an idle computer: a started one that nobody uses costs a pod or a container, and its files wait on their volume for the next start. */
function watchIdle(runtime: ComputeRuntime, jobs: JobManager, options: Pick<StartComputeOptions, 'idleExitMs' | 'onIdle'>): ReturnType<typeof setInterval> {
  const idleExitMs = options.idleExitMs ?? 0;
  const timer = setInterval(
    () => {
      if (jobs.snapshot().some(({ job }) => job.status === 'running')) {
        runtime.noteActivity();

        return;
      }

      if (runtime.idleForMs() >= idleExitMs) {
        clearInterval(timer);
        console.log('[mempengy-compute] Nothing has been asked of this computer for a while: stopping. Its files stay.');
        (options.onIdle ?? (() => process.exit(0)))();
      }
    },
    Math.min(30_000, Math.max(50, Math.floor(idleExitMs / 4)))
  );
  timer.unref();

  return timer;
}

export function startCompute(options: StartComputeOptions): { stop: () => void } {
  const { runtime, jobs } = createComputeRuntime(options);
  const dial = dialControl(runtime, { ...options, url: computeUrlOf(options.hubUrl) });
  const idleTimer = options.idleExitMs ? watchIdle(runtime, jobs, options) : undefined;

  return {
    stop: () => {
      clearInterval(idleTimer);
      dial.stop();
      runtime.stop();
      jobs.killAll();
    }
  };
}
