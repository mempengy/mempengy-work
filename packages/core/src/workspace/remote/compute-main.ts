// What a compute runtime is: the local workspace of the machine it runs on, served over one outbound connection to a control plane.
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { currentChatId } from '../../agent/file-stamps';
import { toolSetup } from '../../tool-setup';
import { ComputeEgress } from '../../git-egress/compute-egress';
import { findUnsavedWorkHere } from '../../unsaved-work';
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
  /**
   * How long an idle computer waits for work that is not saved (a repository with changes not committed or commits not pushed) before it
   * stops anyway, since what it holds is lost when it does. Default four hours; 0 stops without waiting.
   */
  unsavedGraceMs?: number;
  /** What to do when idle for that long. Default: exit the process, as a started computer does so its container or pod ends. */
  onIdle?: () => void;
  /** Finds work that is not saved on this computer. Tests give their own; by default the repositories under the workspace root are read. */
  findUnsaved?: typeof findUnsavedWorkHere;
}

/** The file in a computer's data folder that holds the key it was given when it joined. */
export const CREDENTIAL_FILE = 'credential';

/** Where projects live on this computer: what it was told, else `workspace` in its data folder. */
function workspaceRootOf(options: Pick<StartComputeOptions, 'dataDir' | 'workspaceRoot'>): string {
  return resolve(options.workspaceRoot || process.env['PENGY_WORKSPACE_ROOT'] || join(options.dataDir, 'workspace'));
}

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
  const skillRoots = new Map<string, string>();
  const sandbox = new SandboxManager({
    denyReadPaths: [join(options.dataDir, CREDENTIAL_FILE)],
    egress,
    toolSetup: (folder) => toolSetup(join(options.dataDir, 'cache'), skillRoots.get(currentChatId()) ?? join(options.dataDir, 'skills'))(folder)
  });
  // What happens to a job is told to the server as it happens, so its panel, its notices and the agent's notes work as for its own jobs.
  const push: { current: ComputeRuntime | null } = { current: null };
  const jobs = new JobManager((event) => push.current?.push('jobs', { job: event.job, reported: jobs.isReported(event.job.id) }), sandbox);
  const workspace = createLocalWorkspace({ sandbox, jobs, search: new SearchService(), snapshots: new SnapshotStore(join(options.dataDir, 'snapshots')) });
  const runtime = new ComputeRuntime(workspace, {
    runtimeId: options.runtimeId ?? randomUUID(),
    runTurn: async (turn, local, channel) => {
      const { createTurnRunner } = await import('./turn-runner');
      const { stageSkills } = await import('./turn-skills');
      const skills = await stageSkills(options.dataDir, turn);
      skillRoots.set(turn.options.threadId, skills.shellRoot);
      try {
        return await createTurnRunner(options.dataDir, skills)(turn, local, channel);
      } finally {
        skillRoots.delete(turn.options.threadId);
        skills.dispose();
      }
    },
    workspaceRoot: workspaceRootOf(options),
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

export const DEFAULT_UNSAVED_GRACE_MS = 4 * 60 * 60_000;

/**
 * Ends an idle computer: a started one that nobody uses costs a pod or a container. What it holds goes with it, so while a repository has
 * work that is not saved it waits, up to `unsavedGraceMs`, for the person or the model to come back and save it.
 */
function watchIdle(
  runtime: ComputeRuntime,
  jobs: JobManager,
  options: Pick<StartComputeOptions, 'idleExitMs' | 'onIdle' | 'unsavedGraceMs'> & { root: string; findUnsaved?: typeof findUnsavedWorkHere }
): ReturnType<typeof setInterval> {
  const idleExitMs = options.idleExitMs ?? 0;
  const graceMs = options.unsavedGraceMs ?? DEFAULT_UNSAVED_GRACE_MS;
  let isChecking = false;
  let waitingSince: number | undefined;
  const stopIfIdle = async () => {
    if (jobs.snapshot().some(({ job }) => job.status === 'running')) {
      runtime.noteActivity();
      waitingSince = undefined;

      return;
    }

    if (runtime.idleForMs() < idleExitMs) {
      waitingSince = undefined;

      return;
    }

    const unsaved = graceMs > 0 ? await (options.findUnsaved ?? findUnsavedWorkHere)([options.root]) : [];
    if (runtime.idleForMs() < idleExitMs || jobs.snapshot().some(({ job }) => job.status === 'running')) {
      waitingSince = undefined;
      return;
    }
    if (unsaved.length) {
      waitingSince ??= Date.now();
      if (Date.now() - waitingSince < graceMs) {
        return;
      }

      console.log(`[mempengy-compute] Giving up waiting for work to be saved: ${unsaved.map(({ folder }) => folder).join(', ')} will be lost.`);
    }

    clearInterval(timer);
    console.log(
      `[mempengy-compute] Nothing has been asked of this computer for a while: stopping.${unsaved.length ? '' : ' Nothing on it was waiting to be saved.'}`
    );
    runtime.push('idle', null);
    (options.onIdle ?? (() => setTimeout(() => process.exit(0), 250)))();
  };

  const timer = setInterval(
    () => {
      if (isChecking) {
        return;
      }

      isChecking = true;
      void stopIfIdle().finally(() => {
        isChecking = false;
      });
    },
    Math.min(30_000, Math.max(50, Math.floor(idleExitMs / 4)))
  );
  timer.unref();

  return timer;
}

export function startCompute(options: StartComputeOptions): { stop: () => void } {
  const { runtime, jobs } = createComputeRuntime(options);
  const dial = dialControl(runtime, { ...options, url: computeUrlOf(options.hubUrl) });
  const idleTimer = options.idleExitMs ? watchIdle(runtime, jobs, { ...options, root: workspaceRootOf(options) }) : undefined;

  return {
    stop: () => {
      clearInterval(idleTimer);
      dial.stop();
      runtime.stop();
      jobs.killAll();
    }
  };
}
