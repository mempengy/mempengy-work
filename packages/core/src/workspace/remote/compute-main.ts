// What a compute runtime is: the local workspace of the machine it runs on, served over one outbound connection to a control plane.
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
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
export function createComputeRuntime(options: Pick<StartComputeOptions, 'dataDir' | 'runtimeId'>): { runtime: ComputeRuntime; jobs: JobManager } {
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

export function startCompute(options: StartComputeOptions): { stop: () => void } {
  const { runtime, jobs } = createComputeRuntime(options);
  const dial = dialControl(runtime, { ...options, url: computeUrlOf(options.hubUrl) });

  return {
    stop: () => {
      dial.stop();
      runtime.stop();
      jobs.killAll();
    }
  };
}
