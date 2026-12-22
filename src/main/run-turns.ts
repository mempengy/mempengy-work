import type { AgentEvent, RunOptions, TurnChanges } from '../shared/events';
import { type RunHooks, type TurnOutcome } from './run-hooks';
import { PLAN_NOTE } from './agent/plan-mode';
import { HUDDLE_MODE_NOTE } from './agent/prompts';
import type { NetworkApprovals } from './agent/network-approvals';
import type { AgentService } from './agent/service';
import type { ComputerAccess } from './computer/access';
import type { AttachmentStore } from './attachments';
import type { ThreadStore } from './db';
import type { ChangeTracker } from './change-tracker';
import type { JobManager } from './jobs';
import type { ProjectStore } from './projects';
import type { SnapshotStore, TurnRecord, TurnTrees } from './snapshots';
import type { WorkerStore } from './workers/store';
import type { TranscriptStore } from './transcript-store';
import type { SessionStore } from './sessions';
import type { Settings } from './settings';
import { join } from 'node:path';
import { worthShowing } from './turn-changes';

export type { RunHooks };

export interface RunDeps {
  hooks?: RunHooks;
  settings: Pick<Settings, 'activeModel' | 'helperFor' | 'permissionMode' | 'sandbox'>;
  threads: Pick<ThreadStore, 'get' | 'setModel' | 'canRetitle' | 'setGeneratedTitle' | 'resourceThreadId'>;
  transcripts: Pick<TranscriptStore, 'setTurnTrees' | 'turnOf' | 'latestUserItem'>;
  sessions: Pick<SessionStore, 'emit' | 'user' | 'snapshot' | 'takeNext' | 'take'>;
  agent: Pick<AgentService, 'send' | 'resume' | 'answer' | 'compact' | 'stop' | 'latestCheckpointId' | 'title'>;
  attachments: Pick<AttachmentStore, 'resolve' | 'content'>;
  networkApprovals: Pick<NetworkApprovals, 'allow'>;
  computerAccess?: Pick<ComputerAccess, 'hold' | 'allow' | 'deny'>;
  jobs: Pick<JobManager, 'finished' | 'markTold'>;
  projects: Pick<ProjectStore, 'foldersOf' | 'rootOf' | 'instructionsOf' | 'allowCommand' | 'projectOf'>;
  tracker: Pick<ChangeTracker, 'snapshot'>;
  snapshots: Pick<SnapshotStore, 'track' | 'diff'>;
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

/** A turn that just ended: its message, what was saved with it, and where its changes are measured from. */
interface ClosedTurn {
  itemId: number;
  last: TurnRecord;
  trees: TurnRecord;
}

/** What is recorded around one turn: before it starts and after it ends. */
export class RunTurns {
  /** Chats that already had a title written this session, so a long chat is not re-titled. */
  protected titled = new Set<string>();

  /**
   * The user messages of each chat's running turn: the one that started it, whose changes the turn shows, and the latest,
   * which the turn's end is saved with. They differ once a message has joined mid-run.
   */
  protected turns = new Map<string, { first: number; last: number }>();

  /** Runs still being prepared, which the agent cannot stop yet. */
  protected preparing = new Map<string, { cancelled: boolean }>();

  /** The waiting message each chat sends as soon as the run it is stopping has ended. */
  protected sendingNow = new Map<string, string>();

  /** Waiting messages already handed to a run, until they reach its transcript. */
  protected handed = new Set<string>();

  constructor(protected deps: RunDeps) {}

  /** A huddle expert shares the facilitator's folder: what it changes is shown with the facilitator's turn, so it takes no snapshots of its own. */
  protected isMember(threadId: string): boolean {
    return !!this.deps.hooks?.options?.(threadId)?.sharesFolder;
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

    if (chat?.huddle) {
      notes.push(HUDDLE_MODE_NOTE);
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

  /** What the folders look like before the agent touches them, so this turn's changes can be shown and undone. */
  protected async recordStart(itemId: number, opts: RunOptions) {
    const track = (folder: string) => this.deps.snapshots.track(folder).catch(() => null);
    const start = await track(opts.workspace);
    const folders: Record<string, TurnTrees> = {};
    for (const dir of opts.readOnlyFolders ? [] : (opts.folders ?? [])) {
      const tree = await track(dir);
      if (tree) {
        folders[dir] = { start: tree, end: null };
      }
    }

    if (start || Object.keys(folders).length) {
      this.deps.transcripts.setTurnTrees(itemId, { start, root: opts.workspace, ...(Object.keys(folders).length ? { folders } : {}) });
    }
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

  /**
   * The run ended: save what the folder looks like now with the message that started the turn, and show what the turn changed.
   * This comes before the next waiting message is sent, so the summary stays with its own turn. A run that stops to ask the user
   * is not the end of the turn.
   */
  protected async endTurn(threadId: string, ev: AgentEvent) {
    if (ev.type === 'run_end' && ev.reason === 'interrupted') {
      return;
    }

    try {
      const turn = this.takeTurn(threadId, ev);
      if (!turn) {
        return;
      }

      const root = turn.trees.root ?? this.deps.projects.rootOf(threadId);
      const { end, ends } = await this.recordEndTrees(turn, root);
      await this.showChanges(threadId, turn.trees, { root, end, ends });
    } catch {
      /* the folder or the chat is gone: there is nothing to show */
    }
  }

  /** The turn this run closes: the message that started it, and the trees its changes are measured from. */
  private takeTurn(threadId: string, ev: AgentEvent) {
    const live = this.turns.get(threadId);
    if (this.isMember(threadId)) {
      this.turns.delete(threadId);

      return null;
    }

    const itemId = live?.last ?? (ev.type === 'run_end' ? this.deps.transcripts.latestUserItem(threadId) : null);
    if (itemId == null) {
      return null;
    }

    const last = this.deps.transcripts.turnOf(itemId);
    if (!last || (!live && last.end)) {
      return null;
    } // gone (rewound), or an earlier turn that already ended

    this.turns.delete(threadId);
    // What the turn changed is measured from the message that started it.
    const trees = (live && live.first !== itemId && this.deps.transcripts.turnOf(live.first)) || last;

    return { itemId, last, trees };
  }

  /** Saves how the folders look now with the message. */
  private async recordEndTrees({ itemId, last, trees }: ClosedTurn, root: string) {
    const end = await this.deps.snapshots.track(root);
    const ends: Record<string, TurnTrees> = {};
    for (const [dir, turnTree] of Object.entries(trees.folders ?? {})) {
      const tree = await this.deps.snapshots.track(dir).catch(() => null);
      if (tree) {
        ends[dir] = { start: last.folders?.[dir]?.start ?? turnTree.start, end: tree };
      }
    }

    if (end || Object.keys(ends).length) {
      this.deps.transcripts.setTurnTrees(itemId, { ...(end ? { end } : {}), ...(Object.keys(ends).length ? { folders: ends } : {}) });
    }

    return { end, ends };
  }

  private async showChanges(
    threadId: string,
    trees: ClosedTurn['trees'],
    { root, end, ends }: { root: string; end: string | null; ends: Record<string, TurnTrees> }
  ) {
    const changes: TurnChanges = { files: [], additions: 0, deletions: 0, truncated: false, start: trees.start ?? '', end: end ?? '' };
    const mode = this.deps.threads.get(threadId)?.mode;
    let isRelevant = false;
    const collect = async (folder: string, from: string | null, to: string | null, added: boolean) => {
      if (!from || !to || from === to) {
        return;
      }

      const turnDiff = await this.deps.snapshots.diff(folder, from, to);
      isRelevant ||= worthShowing(mode, added || !!this.deps.projects.projectOf(threadId)?.folderPath, turnDiff.files);
      changes.files.push(...(added ? turnDiff.files.map((file) => ({ ...file, path: join(folder, file.path), start: from, end: to })) : turnDiff.files));
      changes.additions += turnDiff.additions;
      changes.deletions += turnDiff.deletions;
      changes.truncated ||= turnDiff.truncated;
    };

    await collect(root, trees.start, end, false);
    for (const [dir, endTree] of Object.entries(ends)) {
      await collect(dir, trees.folders?.[dir]?.start ?? endTree.start, endTree.end, true);
    }

    if (changes.files.length && isRelevant) {
      this.deps.sessions.emit(threadId, { type: 'turn_changes', changes });
    }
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
