import type { Attachment } from '../shared/attachments';
import type { AgentEvent, AskAnswer, Decision, RunOptions, Steer } from '../shared/events';
import { capped, type RunHooks, type TurnOutcome } from './run-hooks';
import { splitQuotes } from '../shared/quotes';
import { pendingApproval, pendingAsk } from '../shared/transcript';
import { allowChatNetwork } from './agent/shell-network-approval';
import { PLAN_NOTE } from './agent/plan-mode';
import { HUDDLE_MODE_NOTE } from './agent/prompts';
import type { AgentService } from './agent/service';
import type { AttachmentStore } from './attachments';
import type { ThreadStore } from './db';
import type { ChangeTracker } from './change-tracker';
import type { JobManager } from './jobs';
import type { ProjectStore } from './projects';
import type { SnapshotStore } from './snapshots';
import type { WorkerStore } from './workers/store';
import type { SessionStore } from './sessions';
import type { Settings } from './settings';
import { errorMessage } from '../shared/errors';
import { editedPath } from '../shared/policy';
import { join } from 'node:path';
import type { TurnTrees } from './snapshots';
import type { TurnChanges } from '../shared/events';
import { worthShowing } from './turn-changes';

export type { RunHooks };

export interface RunDeps {
  hooks?: RunHooks;
  settings: Pick<Settings, 'activeModel' | 'helperFor' | 'permissionMode' | 'sandbox'>;
  threads: Pick<
    ThreadStore,
    | 'get'
    | 'setModel'
    | 'untitled'
    | 'sideChatTitlePending'
    | 'setGeneratedTitle'
    | 'setSideChatTitle'
    | 'resourceThreadId'
    | 'setTurnTrees'
    | 'turnOf'
    | 'latestUserItem'
  >;
  sessions: Pick<SessionStore, 'emit' | 'user' | 'snapshot' | 'takeNext' | 'take'>;
  agent: Pick<AgentService, 'send' | 'resume' | 'answer' | 'compact' | 'stop' | 'latestCheckpointId' | 'title'>;
  attachments: Pick<AttachmentStore, 'resolve' | 'content'>;
  jobs: Pick<JobManager, 'finished' | 'markTold'>;
  projects: Pick<ProjectStore, 'foldersOf' | 'rootOf' | 'instructionsOf' | 'allowCommand' | 'projectOf'>;
  tracker: Pick<ChangeTracker, 'snapshot'>;
  snapshots: Pick<SnapshotStore, 'track' | 'diff'>;
  /** Background workers, for telling a chat what finished. Absent in tests. */
  workers?: Pick<WorkerStore, 'finished' | 'markTold'>;
  /** A turn ended for good (not paused for approval): how, and the chat's last message. */
  onTurnEnd?: (threadId: string, outcome: TurnOutcome, text: string) => void;
}

const NO_MODEL = 'No model yet. Connect a provider in Settings.';

/** How a turn ended for good, or undefined for an event that does not end it. */
const turnOutcome = (ev: AgentEvent): TurnOutcome | undefined => {
  if (ev.type === 'error') {
    return 'failed';
  }

  if (ev.type !== 'run_end' || ev.reason === 'interrupted') {
    return undefined;
  }

  return ev.reason === 'stopped' ? 'stopped' : 'done';
};

/**
 * Starts, continues and stops the agent's runs. Every event a run produces goes to the chat's session, which saves it and
 * shows it to the windows. Messages sent meanwhile join the run after its next tool calls; any still waiting when it ends
 * are sent next, one at a time.
 */
export class RunCoordinator {
  /** Chats that already had a title written this session, so a long chat is not re-titled. */
  private titled = new Set<string>();
  /**
   * The user messages of each chat's running turn: the one that started it, whose changes the turn shows, and the latest,
   * which the turn's end is saved with. They differ once a message has joined mid-run.
   */
  private turns = new Map<string, { first: number; last: number }>();
  /** Runs still being prepared, which the agent cannot stop yet. */
  private preparing = new Map<string, { cancelled: boolean }>();
  /** The waiting message each chat sends as soon as the run it is stopping has ended. */
  private sendingNow = new Map<string, string>();
  /** Waiting messages already handed to a run, until they reach its transcript. */
  private handed = new Set<string>();

  constructor(private d: RunDeps) {}

  /** A huddle expert shares the facilitator's folder: what it changes is shown with the facilitator's turn, so it takes no snapshots of its own. */
  private isMember(threadId: string): boolean {
    return !!this.d.hooks?.options?.(threadId)?.sharesFolder;
  }

  /** A message from the user starts a run. */
  start(threadId: string, text: string, atts: Attachment[] = []) {
    const { settings, threads, sessions, agent, attachments } = this.d;
    if (!settings.activeModel) {
      return this.fail(threadId, NO_MODEL);
    }

    const opts = this.optionsFor(threadId);
    if (!opts) {
      return;
    }

    const model = opts.model;
    const files = attachments.resolve(atts);
    const checkpointId = agent.latestCheckpointId(threadId);
    const emit = this.emitter(threadId);
    const previousModel = threads.get(threadId)?.model;
    if (previousModel && previousModel !== model) {
      threads.setModel(threadId, model);
      emit({ type: 'model_change', from: previousModel, to: model });
    }

    const itemId = sessions.user(threadId, text, files, checkpointId);
    this.turns.set(threadId, { first: itemId, last: itemId });
    const prep = { cancelled: false };
    this.preparing.set(threadId, prep);
    // Name the thread from its first user message right away, without waiting for the reply (once per thread per session).
    const sideChatTitle = threads.sideChatTitlePending(threadId);
    if (!this.titled.has(threadId) && (!!threads.untitled(threadId) || sideChatTitle)) {
      this.titled.add(threadId);
      const prompt = splitQuotes(text).question || files[0]?.name || text;
      void this.generateTitle(threadId, model, prompt, sideChatTitle, emit);
    }

    void this.prepareAndSend({ ...opts, model }, prep, itemId, text, files, emit);
  }

  /** Everything between the user's message being recorded and the agent getting it. Whatever goes wrong here ends the run with an error. */
  private async prepareAndSend(
    opts: RunOptions,
    prep: { cancelled: boolean },
    itemId: number,
    text: string,
    files: Attachment[],
    emit: (ev: AgentEvent) => void
  ) {
    const { threadId } = opts;
    let content: string | unknown[];
    try {
      content = await this.d.attachments.content(text, files);
      if (prep.cancelled) {
        return;
      }

      const { notes, told } = this.notesFor(threadId);
      if (notes.length) {
        const note = notes.join('\n');
        content = typeof content === 'string' ? `${content}\n\n${note}` : [...content, { type: 'text', text: note }];
      }

      if (!this.isMember(threadId)) {
        await this.recordStart(itemId, opts);
      }

      if (prep.cancelled) {
        return;
      }

      told();
    } catch (e) {
      // A stopped run has already ended, and a newer one may be getting ready.
      if (prep.cancelled) {
        return;
      }

      this.preparing.delete(threadId);

      return this.fail(threadId, errorMessage(e));
    }

    this.preparing.delete(threadId);
    await this.d.agent.send(opts, content, emit);
  }

  /** What the agent is told along with the user's message, not shown in the transcript. `told` marks what is said only once: call it when the message goes out. */
  private notesFor(threadId: string): { notes: string[]; told: () => void } {
    const { threads, jobs, workers, hooks } = this.d;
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

    for (const w of doneWorkers) {
      notes.push(`[Mempengy] Worker "${w.name}" ${w.status}. Review it with worker_status, then merge or discard it.`);
    }

    notes.push(...(hooks?.notes?.(threadId) ?? []));

    return {
      notes,
      told: () => {
        jobs.markTold(doneJobs.map((j) => j.id));
        workers?.markTold(doneWorkers.map((w) => w.threadId));
      }
    };
  }

  /** What the folders look like before the agent touches them, so this turn's changes can be shown and undone. */
  private async recordStart(itemId: number, opts: RunOptions) {
    const track = (folder: string) => this.d.snapshots.track(folder).catch(() => null);
    const start = await track(opts.workspace);
    const folders: Record<string, TurnTrees> = {};
    for (const dir of opts.readOnlyFolders ? [] : (opts.folders ?? [])) {
      const tree = await track(dir);
      if (tree) {
        folders[dir] = { start: tree, end: null };
      }
    }

    if (start || Object.keys(folders).length) {
      this.d.threads.setTurnTrees(itemId, { start, root: opts.workspace, ...(Object.keys(folders).length ? { folders } : {}) });
    }
  }

  private async generateTitle(threadId: string, model: string, prompt: string, sideChatTitle: boolean, emit: (ev: AgentEvent) => void) {
    try {
      const { settings, threads, agent } = this.d;
      const quick = settings.helperFor('quick');
      let t = await agent.title(quick || model, prompt);
      if (!t && quick && quick !== model) {
        t = await agent.title(model, prompt);
      }

      const updated = t && (sideChatTitle ? threads.setSideChatTitle(threadId, t) : threads.setGeneratedTitle(threadId, t));
      if (updated && t) {
        emit({ type: 'title', title: t });
      }
    } catch {
      /* title generation is best-effort; never disrupt the run */
    }
  }

  /** The user decided on a tool call the run was waiting on. */
  resume(threadId: string, decisions: Decision[]) {
    const opts = this.optionsFor(threadId);
    if (!opts) {
      return;
    }

    const emit = this.emitter(threadId);
    if (decisions.some((d) => d.type !== 'reject' && d.scope === 'chat')) {
      allowChatNetwork(threadId);
    }

    for (const d of decisions) {
      if (d.type === 'approve' && d.alwaysAllow) {
        this.d.projects.allowCommand(threadId, d.alwaysAllow);
      }
    }

    emit({ type: 'decision', decisions });
    void this.d.agent.resume(opts, decisions, emit);
  }

  /** The user answered the agent's questions (null: skipped). */
  answer(threadId: string, callId: string, answers: AskAnswer[] | null) {
    const opts = this.optionsFor(threadId);
    if (!opts) {
      return;
    }

    const emit = this.emitter(threadId);
    emit({ type: 'answered', callId, answers });
    void this.d.agent.answer(opts, answers, emit);
  }

  /** A run waiting on the user is paused, so it is let go first (the approval rejected, the question skipped), then stopped. */
  stop(threadId: string) {
    this.sendingNow.delete(threadId);
    this.halt(threadId);
  }

  /** Whether a chat is between steps of a run, or has one going: a message sent now would start a second run. */
  isBusy(threadId: string): boolean {
    const status = this.d.sessions.snapshot(threadId).state.status;

    return this.preparing.has(threadId) || status === 'running' || status === 'approval';
  }

  /** Stop what is running and send this waiting message now. The others stay as they were. */
  sendNow(threadId: string, id: string) {
    const st = this.d.sessions.snapshot(threadId).state;
    if (st.status !== 'running' && st.status !== 'approval') {
      return void this.sendTaken(threadId, id);
    }

    if (!st.queue?.items.some((i) => i.id === id)) {
      return;
    }

    this.sendingNow.set(threadId, id);
    this.halt(threadId);
  }

  private halt(threadId: string) {
    const prep = this.preparing.get(threadId);
    if (prep) {
      prep.cancelled = true;
      this.preparing.delete(threadId);

      return this.emitter(threadId)({ type: 'run_end', threadId, reason: 'stopped' });
    }

    const st = this.d.sessions.snapshot(threadId).state;
    if (st.status === 'approval') {
      const asking = pendingAsk(st);
      if (asking) {
        this.answer(threadId, asking.callId, null);
      }

      const pending = pendingApproval(st);
      if (pending) {
        this.resume(
          threadId,
          pending.requests.map(() => ({ type: 'reject' as const, message: 'Stopped by the user.' }))
        );
      }
    }

    this.d.agent.stop(threadId);
  }

  /** Summarize the chat's earlier messages now. */
  compact(threadId: string) {
    if (!this.d.settings.activeModel) {
      return this.fail(threadId, NO_MODEL);
    }

    const opts = this.optionsFor(threadId);
    if (opts) {
      void this.d.agent.compact(opts, this.emitter(threadId));
    }
  }

  /** The user lifted the pause on the waiting messages: send the next one. */
  resumeQueue(threadId: string) {
    this.drain(threadId, true);
  }

  /** Where the chat works and what its project tells the agent. Fails the run with a plain message if the folder is gone. */
  private optionsFor(threadId: string) {
    const { projects, settings } = this.d;
    try {
      const row = this.d.threads.get(threadId);
      const mode = row?.mode ?? 'work';
      const added = projects.foldersOf(threadId);
      const folders = added.readOnly ? [] : added.folders;
      const hooked = this.d.hooks?.options?.(threadId);
      const hat = hooked?.hat;
      // An expert with its own model runs on it; the chat's model is the default.
      const model = hooked?.model || settings.activeModel;
      const permission = capped(hooked?.permission ?? row?.permission ?? settings.permissionMode, hooked?.permissionCap);
      const openRules = !!hooked?.openRules;

      return {
        threadId,
        openRules,
        promptExtra: hooked?.promptExtra,
        readOnly: !!hooked?.readOnly,
        workspace: projects.rootOf(threadId),
        folders: added.folders,
        readOnlyFolders: added.readOnly,
        missingFolders: added.missing,
        instructions: projects.instructionsOf(threadId),
        model,
        permission,
        sandbox: settings.sandbox,
        mode,
        hat,
        steer: () => this.steer(threadId, folders)
      };
    } catch (err) {
      this.fail(threadId, errorMessage(err));

      return null;
    }
  }

  /**
   * The waiting messages, for a run that is between steps. None while the queue is paused or the run is about to be stopped.
   * Each one's place in the transcript also marks the folders as they are now, so a rewind to it can put them back.
   */
  private async steer(threadId: string, folders: string[]): Promise<Steer[]> {
    const { sessions, attachments, agent, projects } = this.d;
    const queue = sessions.snapshot(threadId).state.queue;
    const paused = !queue || queue.paused || this.sendingNow.has(threadId);
    const waiting = paused ? [] : queue.items.filter((i) => !this.handed.has(i.id));
    // Messages other chats sent to this one while it was running join it here, as the user's queued messages do.
    const inbox = this.d.hooks?.inbox?.(threadId) ?? [];
    if (!waiting.length && !inbox.length) {
      return [];
    }

    for (const i of waiting) {
      this.handed.add(i.id);
    }

    const root = projects.rootOf(threadId);
    const member = this.isMember(threadId);
    const track = (folder: string) => (member ? Promise.resolve(null) : this.d.snapshots.track(folder).catch(() => null));
    const tree = await track(root);
    const trees: Record<string, string> = {};
    for (const dir of folders) {
      const t = await track(dir);
      if (t) {
        trees[dir] = t;
      }
    }

    const checkpointId = agent.latestCheckpointId(threadId);
    const fromUsers = await Promise.all(
      waiting.map(async (m) => {
        const files = attachments.resolve(m.attachments);

        return {
          content: await attachments.content(m.text, files),
          record: () => {
            sessions.take(threadId, m.id);
            this.handed.delete(m.id);
            const itemId = sessions.user(threadId, m.text, files, checkpointId);
            const turn = this.turns.get(threadId);
            if (turn) {
              this.endSegment(turn.last, tree, trees);
            }

            this.turns.set(threadId, { first: turn?.first ?? itemId, last: itemId });
            if (tree || Object.keys(trees).length) {
              this.d.threads.setTurnTrees(itemId, {
                start: tree,
                root,
                ...(Object.keys(trees).length ? { folders: Object.fromEntries(Object.entries(trees).map(([d, start]) => [d, { start, end: null }])) } : {})
              });
            }
          }
        };
      })
    );
    const fromInbox: Steer[] = inbox.map((text) => ({
      content: text,
      record: () => {
        const itemId = sessions.user(threadId, text, [], checkpointId);
        const turn = this.turns.get(threadId);
        if (turn) {
          this.endSegment(turn.last, tree, trees);
        }

        this.turns.set(threadId, { first: turn?.first ?? itemId, last: itemId });
      }
    }));

    return [...fromUsers, ...fromInbox];
  }

  /** A message joined mid-turn: what came before it ends with the folders as they were then. */
  private endSegment(itemId: number, end: string | null, trees: Record<string, string>) {
    const before = this.d.threads.turnOf(itemId);
    if (!before) {
      return;
    }

    const folders = Object.fromEntries(Object.entries(before.folders ?? {}).map(([dir, t]) => [dir, { start: t.start, end: trees[dir] ?? null }]));
    this.d.threads.setTurnTrees(itemId, { end, ...(Object.keys(folders).length ? { folders } : {}) });
  }

  /** What the chat last said (or the error that ended it), for a worker's report. */
  private lastText(threadId: string, ev: AgentEvent): string {
    if (ev.type === 'error') {
      return ev.message;
    }

    const blocks = this.d.sessions.snapshot(threadId).state.blocks;
    for (let i = blocks.length - 1; i >= 0 && blocks[i].kind !== 'user'; i--) {
      const b = blocks[i];
      if (b.kind === 'text' && b.text.trim()) {
        return b.text;
      }
    }

    return '';
  }

  private emitter(threadId: string) {
    return (ev: AgentEvent) => {
      const edited = ev.type === 'tool_start' && editedPath(ev.call.name, ev.call.args);
      if (edited) {
        this.snapshotFile(threadId, edited);
      }

      this.d.sessions.emit(threadId, ev);
      this.d.hooks?.onEvent?.(threadId, ev);
      const outcome = turnOutcome(ev);
      if (outcome) {
        this.d.onTurnEnd?.(threadId, outcome, this.lastText(threadId, ev));
        // After the app's own end-of-turn work, which records what the chat last said: the hooks read it.
        this.d.hooks?.onTurnEnd?.(threadId, outcome);
      }

      if (ev.type === 'run_end' || ev.type === 'error') {
        void this.endTurn(threadId, ev).finally(() => this.drain(threadId));
      }
    };
  }

  /**
   * The run ended: save what the folder looks like now with the message that started the turn, and show what the turn changed.
   * This comes before the next waiting message is sent, so the summary stays with its own turn. A run that stops to ask the user
   * is not the end of the turn.
   */
  private async endTurn(threadId: string, ev: AgentEvent) {
    if (ev.type === 'run_end' && ev.reason === 'interrupted') {
      return;
    }

    try {
      const live = this.turns.get(threadId);
      if (this.isMember(threadId)) {
        return void this.turns.delete(threadId);
      }

      const itemId = live?.last ?? (ev.type === 'run_end' ? this.d.threads.latestUserItem(threadId) : null);
      if (itemId == null) {
        return;
      }

      const last = this.d.threads.turnOf(itemId);
      if (!last || (!live && last.end)) {
        return;
      } // gone (rewound), or an earlier turn that already ended

      this.turns.delete(threadId);
      // What the turn changed is measured from the message that started it.
      const trees = (live && live.first !== itemId && this.d.threads.turnOf(live.first)) || last;
      const root = trees.root ?? this.d.projects.rootOf(threadId);
      const end = await this.d.snapshots.track(root);
      const ends: Record<string, TurnTrees> = {};
      for (const [dir, t] of Object.entries(trees.folders ?? {})) {
        const tree = await this.d.snapshots.track(dir).catch(() => null);
        if (tree) {
          ends[dir] = { start: last.folders?.[dir]?.start ?? t.start, end: tree };
        }
      }

      if (end || Object.keys(ends).length) {
        this.d.threads.setTurnTrees(itemId, { ...(end ? { end } : {}), ...(Object.keys(ends).length ? { folders: ends } : {}) });
      }

      const changes: TurnChanges = { files: [], additions: 0, deletions: 0, truncated: false, start: trees.start ?? '', end: end ?? '' };
      const mode = this.d.threads.get(threadId)?.mode;
      let relevant = false;
      const collect = async (folder: string, from: string | null, to: string | null, added: boolean) => {
        if (!from || !to || from === to) {
          return;
        }

        const d = await this.d.snapshots.diff(folder, from, to);
        relevant ||= worthShowing(mode, added || !!this.d.projects.projectOf(threadId)?.folderPath, d.files);
        changes.files.push(...(added ? d.files.map((f) => ({ ...f, path: join(folder, f.path), start: from, end: to })) : d.files));
        changes.additions += d.additions;
        changes.deletions += d.deletions;
        changes.truncated ||= d.truncated;
      };

      await collect(root, trees.start, end, false);
      for (const [dir, t] of Object.entries(ends)) {
        await collect(dir, trees.folders?.[dir]?.start ?? t.start, t.end, true);
      }

      if (changes.files.length && relevant) {
        this.d.sessions.emit(threadId, { type: 'turn_changes', changes });
      }
    } catch {
      /* the folder or the chat is gone: there is nothing to show */
    }
  }

  /** The file as it was before the agent first changed it, so the Files tab can show what changed. */
  private snapshotFile(threadId: string, path: unknown) {
    if (typeof path !== 'string') {
      return;
    }

    try {
      this.d.tracker.snapshot(this.d.threads.resourceThreadId(threadId), this.d.projects.rootOf(threadId), path, this.d.projects.foldersOf(threadId).folders);
    } catch {
      /* the folder is gone: the run is about to fail with a plain message */
    }
  }

  private sendTaken(threadId: string, id: string): boolean {
    const item = this.d.sessions.take(threadId, id);
    if (item) {
      this.start(threadId, item.text, item.attachments);
    }

    return !!item;
  }

  private fail(threadId: string, message: string) {
    this.emitter(threadId)({ type: 'error', message });
  }

  /** The run ended: send the message asked for now, or else the next one waiting unless a stop or error paused the queue. */
  private drain(threadId: string, resumed = false) {
    const st = this.d.sessions.snapshot(threadId).state;
    if (st.status !== 'running' && st.status !== 'approval') {
      for (const i of st.queue?.items ?? []) {
        this.handed.delete(i.id);
      }

      const now = this.sendingNow.get(threadId);
      this.sendingNow.delete(threadId);
      if (now && this.sendTaken(threadId, now)) {
        return;
      }
    }

    const next = this.d.sessions.takeNext(threadId, resumed);
    if (next) {
      this.start(threadId, next.text, next.attachments);
    }
  }
}
