// What a compute runtime is: the local workspace of the machine it runs on, served over one outbound connection to a control plane.
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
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

/** The channel's address on a control plane: the same host, `wss` for `https`. */
export function computeUrlOf(hubUrl: string): string {
  const url = new URL('/api/compute', hubUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';

  return url.toString();
}

export function startCompute(options: StartComputeOptions): { stop: () => void } {
  mkdirSync(options.dataDir, { recursive: true });
  const sandbox = new SandboxManager();
  const jobs = new JobManager(() => undefined, sandbox);
  const workspace = createLocalWorkspace({ sandbox, jobs, search: new SearchService(), snapshots: new SnapshotStore(join(options.dataDir, 'snapshots')) });
  const runtime = new ComputeRuntime(workspace, { runtimeId: options.runtimeId ?? randomUUID() });
  const dial = dialControl(runtime, { ...options, url: computeUrlOf(options.hubUrl) });

  return {
    stop: () => {
      dial.stop();
      runtime.stop();
      jobs.killAll();
    }
  };
}
