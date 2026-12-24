import type { AgentEvent, FinishedWork, RunOptions } from '../shared/events';
import { errorMessage } from '../shared/errors';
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
  settings: Pick<Settings, 'activeModel' | 'helperFor' | 'orchestrator' | 'permissionMode' | 'sandbox'>;
  threads: Pick<ThreadStore, 'get' | 'setModel' | 'canRetitle' | 'setGeneratedTitle' | 'resourceThreadId' | 'sandboxChoice'>;
  sessions: Pick<SessionStore, 'emit' | 'enqueue' | 'release' | 'user' | 'snapshot' | 'takeNext' | 'take'>;
  agent: Pick<AgentService, 'send' | 'resume' | 'answer' | 'compact' | 'stop' | 'latestCheckpointId' | 'title'>;
  attachments: Pick<AttachmentStore, 'resolve' | 'content'>;
  networkApprovals: Pick<NetworkApprovals, 'allow' | 'allowListening'>;
  computerAccess?: Pick<ComputerAccess, 'hold' | 'allow' | 'deny'>;
  jobs: Pick<JobManager, 'finished' | 'markTold'>;
  projects: Pick<ProjectStore, 'foldersOf' | 'rootOf' | 'instructionsOf' | 'allowCommand' | 'projectOf'>;
  tracker: Pick<ChangeTracker, 'snapshot'>;
  /** Background workers, for telling a chat what finished. Absent in tests. */
  workers?: Pick<WorkerStore, 'finished' | 'markTold' | 'isWorker'>;
  /** How long to wait after background work ends before waking the chat, so work that ends together is told together. */
  wakeDelayMs?: number;
  /** A turn ended for good (not paused for approval): how, and the chat's last message. */
  onTurnEnd?: (threadId: string, outcome: TurnOutcome, text: string) => void;
}

/** Put before a note that goes out on its own. It must not start with "[Mempengy] ", which marks a compaction note. */
export const WAKE_PREFACE =
  '(Automatic notice from the app, not a message from the user. Background work you started has ended: carry on with what it was for.)';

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

  /** What the agent is told along with a message, not shown in the transcript. `told` marks what is said only once: call it when the message goes out. */
  protected notesFor(threadId: string): { notes: string[]; told: () => void } {
    const { threads, hooks } = this.deps;
    const chat = threads.get(threadId);
    const background = this.finishedWork(threadId);
    const notes = [...(chat?.plan ? [PLAN_NOTE] : []), ...background.notes, ...(hooks?.notes?.(threadId) ?? [])];

    return { notes, told: background.told };
  }

  /**
   * The background jobs and workers that ended and the agent has not been told of. `news` leaves out what somebody stopped:
   * it is mentioned with the next message, but is no reason to interrupt or wake the agent.
   */
  protected finishedWork(threadId: string): { notes: string[]; news: FinishedWork[]; told: () => void } {
    const { jobs, workers } = this.deps;
    const doneJobs = jobs.finished(threadId);
    const doneWorkers = workers?.finished(threadId) ?? [];
    const notes: string[] = [];
    if (doneJobs.length) {
      notes.push(
        `[Mempengy] Background jobs finished since your last turn: ${doneJobs.map((j) => `${j.id} "${j.name}" ${j.status}${j.exitCode !== null ? ` (exit ${j.exitCode})` : ''}`).join('; ')}. Read their output with bash_output if it matters.`
      );
    }

    for (const worker of doneWorkers) {
      notes.push(`[Mempengy] Worker "${worker.name}" ${worker.status}. Review it with worker_status, then merge or discard it.`);
    }

    const news: FinishedWork[] = [
      ...doneJobs.filter((j) => j.status !== 'killed').map((j) => ({ kind: 'job' as const, name: j.name, status: j.status })),
      ...doneWorkers.filter((worker) => worker.status !== 'stopped').map((worker) => ({ kind: 'worker' as const, name: worker.name, status: worker.status }))
    ];

    return {
      notes,
      news,
      told: () => {
        jobs.markTold(doneJobs.map((j) => j.id));
        workers?.markTold(doneWorkers.map((worker) => worker.threadId));
      }
    };
  }

  protected async prepareAndWake(opts: RunOptions, prep: { cancelled: boolean }, emit: (ev: AgentEvent) => void) {
    const { threadId } = opts;
    let content: string;
    try {
      await this.recorder.beginUnprompted(threadId, opts);
      if (prep.cancelled) {
        return;
      }

      const { notes, told } = this.notesFor(threadId);
      content = [WAKE_PREFACE, ...notes].join('\n');
      told();
    } catch (e) {
      if (prep.cancelled) {
        return;
      }

      this.preparing.delete(threadId);

      return emit({ type: 'error', message: errorMessage(e) });
    }

    this.preparing.delete(threadId);
    await this.deps.agent.send(opts, content, emit);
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
    for (let i = blocks.length - 1; i >= 0 && blocks[i].kind !== 'user' && blocks[i].kind !== 'wake'; i--) {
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
