import type { AgentEvent } from '../shared/events';
import { type RunHooks, type TurnOutcome } from './run-hooks';
import { PLAN_NOTE } from './agent/plan-mode';
import type { NetworkApprovals } from './agent/network-approvals';
import type { AgentService } from './agent/service';
import type { ComputerAccess } from './computer/access';
import type { AttachmentStore } from './attachments';
import type { ThreadStore } from './db';
import type { ChangeTracker } from './change-tracker';
import type { JobManager } from './jobs';
import type { ProjectStore } from './projects';
import type { WorkerStore } from './workers/store';
import type { SessionStore } from './sessions';
import type { Settings } from './settings';
import { TurnRecorder, type TurnRecorderDeps } from './turn-recorder';

export type { RunHooks };

export interface RunDeps extends TurnRecorderDeps {
  hooks?: RunHooks;
  settings: Pick<Settings, 'activeModel' | 'helperFor' | 'permissionMode' | 'sandbox'>;
  threads: Pick<ThreadStore, 'get' | 'setModel' | 'canRetitle' | 'setGeneratedTitle' | 'resourceThreadId' | 'sandboxChoice'>;
  sessions: Pick<SessionStore, 'emit' | 'enqueue' | 'release' | 'user' | 'snapshot' | 'takeNext' | 'take'>;
  agent: Pick<AgentService, 'send' | 'resume' | 'answer' | 'compact' | 'stop' | 'latestCheckpointId' | 'title'>;
  attachments: Pick<AttachmentStore, 'resolve' | 'content'>;
  networkApprovals: Pick<NetworkApprovals, 'allow'>;
  computerAccess?: Pick<ComputerAccess, 'hold' | 'allow' | 'deny'>;
  jobs: Pick<JobManager, 'finished' | 'markTold'>;
  projects: Pick<ProjectStore, 'foldersOf' | 'rootOf' | 'instructionsOf' | 'allowCommand' | 'projectOf'>;
  tracker: Pick<ChangeTracker, 'snapshot'>;
  /** Background workers, for telling a chat what finished. Absent in tests. */
  workers?: Pick<WorkerStore, 'finished' | 'markTold'>;
  /** A turn ended for good (not paused for approval): how, and the chat's last message. */
  onTurnEnd?: (threadId: string, outcome: TurnOutcome, text: string) => void;
}

export const NO_MODEL = 'No model yet. Connect a provider in Settings.';

/** How a turn ended for good, or undefined for an event that does not end it. */
export const turnOutcome = (ev: AgentEvent): TurnOutcome | undefined => {
  if (ev.type === 'error') {
    return 'failed';
  }

  if (ev.type !== 'run_end' || ev.reason === 'interrupted') {
    return undefined;
  }

  return ev.reason === 'stopped' ? 'stopped' : 'done';
};

/** What goes with one turn: the notes the agent gets, the chat's title, and what is recorded of it. */
export class RunTurns {
  /** Chats that already had a title written this session, so a long chat is not re-titled. */
  protected titled = new Set<string>();

  /** What each turn changed in the chat's folders. */
  protected recorder: TurnRecorder;

  /** Runs still being prepared, which the agent cannot stop yet. */
  protected preparing = new Map<string, { cancelled: boolean }>();

  /** The waiting message each chat sends as soon as the run it is stopping has ended. */
  protected sendingNow = new Map<string, string>();

  /** Waiting messages already handed to a run, until they reach its transcript. */
  protected handed = new Set<string>();

  constructor(protected deps: RunDeps) {
    this.recorder = new TurnRecorder(deps, (threadId) => !!deps.hooks?.options?.(threadId)?.sharesFolder);
  }

  /** What the agent is told along with the user's message, not shown in the transcript. `told` marks what is said only once: call it when the message goes out. */
  protected notesFor(threadId: string): { notes: string[]; told: () => void } {
    const { threads, jobs, workers, hooks } = this.deps;
    const chat = threads.get(threadId);
    const doneJobs = jobs.finished(threadId);
    const doneWorkers = workers?.finished(threadId) ?? [];
    const notes: string[] = [];
    if (chat?.plan) {
      notes.push(PLAN_NOTE);
    }

    if (doneJobs.length) {
      notes.push(
        `[Mempengy] Background jobs finished since your last turn: ${doneJobs.map((j) => `${j.id} "${j.name}" ${j.status}${j.exitCode !== null ? ` (exit ${j.exitCode})` : ''}`).join('; ')}. Read their output with bash_output if it matters.`
      );
    }

    for (const worker of doneWorkers) {
      notes.push(`[Mempengy] Worker "${worker.name}" ${worker.status}. Review it with worker_status, then merge or discard it.`);
    }

    notes.push(...(hooks?.notes?.(threadId) ?? []));

    return {
      notes,
      told: () => {
        jobs.markTold(doneJobs.map((j) => j.id));
        workers?.markTold(doneWorkers.map((worker) => worker.threadId));
      }
    };
  }

  protected async generateTitle(threadId: string, { model, prompt }: { model: string; prompt: string }, emit: (ev: AgentEvent) => void) {
    try {
      const { settings, threads, agent } = this.deps;
      const quick = settings.helperFor('quick');
      let title = await agent.title(threadId, quick || model, prompt);
      if (!title && quick && quick !== model) {
        title = await agent.title(threadId, model, prompt);
      }

      if (title && threads.setGeneratedTitle(threadId, title)) {
        emit({ type: 'title', title });
      }
    } catch {
      /* title generation is best-effort; never disrupt the run */
    }
  }

  /** What the chat last said (or the error that ended it), for a worker's report. */
  protected lastText(threadId: string, ev: AgentEvent): string {
    if (ev.type === 'error') {
      return ev.message;
    }

    const blocks = this.deps.sessions.snapshot(threadId).state.blocks;
    for (let i = blocks.length - 1; i >= 0 && blocks[i].kind !== 'user'; i--) {
      const block = blocks[i];
      if (block.kind === 'text' && block.text.trim()) {
        return block.text;
      }
    }

    return '';
  }

  /** The file as it was before the agent first changed it, so the Files tab can show what changed. */
  protected snapshotFile(threadId: string, path: unknown) {
    if (typeof path !== 'string') {
      return;
    }

    try {
      this.deps.tracker.snapshot(
        this.deps.threads.resourceThreadId(threadId),
        this.deps.projects.rootOf(threadId),
        path,
        this.deps.projects.foldersOf(threadId).folders
      );
    } catch {
      /* the folder is gone: the run is about to fail with a plain message */
    }
  }
}
