import { rememberForChat } from './agent/network-approvals';
import type { Attachment } from '@mempengy/shared/attachments';
import type { AgentEvent, AskAnswer, Decision, PermissionMode, RunOptions, ThreadMode } from '@mempengy/shared/events';
import { chatModelOf } from '@mempengy/shared/ipc/settings';
import { type RunOverrides, capped } from './run-hooks';
import { forChat, type Queue } from '@mempengy/shared/queue';
import { splitQuotes } from '@mempengy/shared/quotes';
import { findTask, pendingApproval, pendingAsk } from '@mempengy/shared/transcript';
import { errorMessage } from '@mempengy/shared/errors';
import { editedPath } from '@mempengy/shared/policy';
import {
  finishedWorkFor,
  generateThreadTitle,
  lastTextOf,
  NO_MODEL,
  notesForTurn,
  RESUME_PREFACE,
  snapshotEditedFile,
  turnOutcome,
  WAKE_PREFACE,
  type RunDeps
} from './run-turns';
import { debugKeySharing } from './debug-key-sharing';
import { runInThread } from './agent/providers/thread-context';
import { RunSteerer } from './run-steering';
import { threadSandbox } from './thread-sandbox';
import { TurnRecorder } from './turn-recorder';
import { Wakes } from './run-wakes';
import type { AgentDecision } from './agent/service';

export { type RunDeps };
export { MAX_WAKES } from './run-wakes';

/**
 * Starts, continues and stops the agent's runs. Every event a run produces goes to the chat's session, which saves it and
 * shows it to the windows. Messages sent meanwhile join the run after its next tool calls; any still waiting when it ends
 * are sent next, one at a time.
 */
export class RunCoordinator {
  /** Chats that already had a title written this session, so a long chat is not re-titled. */
  private readonly titled = new Set<string>();

  /** What each turn changed in the chat's folders. */
  private readonly recorder: TurnRecorder;

  /** Runs still being prepared, which the agent cannot stop yet. */
  private readonly preparing = new Map<string, { cancelled: boolean }>();

  /** Runs being got ready and turns being recorded, each with its chat. Closing waits for them. */
  private readonly unfinished = new Map<Promise<unknown>, string>();

  /** Set once this user's container is closing: nothing new is sent to the agent. */
  private isClosing = false;

  /** The waiting message each chat sends as soon as the run it is stopping has ended. */
  private readonly sendingNow = new Map<string, string>();

  /** Waiting messages already handed to a run, until they reach its transcript. */
  private readonly handed = new Set<string>();

  private readonly steerer: RunSteerer;

  /** Which chats start a turn when their background work ends, and when. */
  private readonly wakes: Wakes;

  constructor(private readonly deps: RunDeps) {
    this.recorder = new TurnRecorder(deps, (threadId) => !!deps.hooks?.options?.(threadId)?.sharesFolder);
    this.steerer = new RunSteerer({ deps, recorder: this.recorder, sendingNow: this.sendingNow, handed: this.handed });
    this.wakes = new Wakes(deps, {
      hasNews: (threadId) => finishedWorkFor(deps, threadId).news.length > 0,
      wake: (threadId) => this.wake(threadId)
    });
  }

  /** Makes closing wait for work on a chat. Call the returned function once the work is done or given up. */
  private holdClosing(threadId: string): () => void {
    let settle = () => {};
    const work = new Promise<void>((resolve) => {
      settle = () => {
        this.unfinished.delete(work);
        resolve();
      };
    });
    this.unfinished.set(work, threadId);

    return settle;
  }

  private async prepareAndWake(
    opts: RunOptions,
    { prep, settle, preface = WAKE_PREFACE }: { prep: { cancelled: boolean }; settle: () => void; preface?: string },
    emit: (ev: AgentEvent) => void
  ) {
    const { threadId } = opts;
    let content: string;
    try {
      await this.recorder.beginUnprompted(threadId, opts);
      if (prep.cancelled) {
        return;
      }

      const { notes, told } = notesForTurn(this.deps, threadId);
      content = [preface, ...notes].join('\n');
      told();
    } catch (e) {
      if (prep.cancelled) {
        return;
      }

      this.preparing.delete(threadId);

      return emit({ type: 'error', message: errorMessage(e) });
    }

    this.preparing.delete(threadId);
    settle();
    if (!this.isClosing) {
      await this.deps.agent.send(opts, content, emit);
    }
  }

  /**
   * A background job or worker of this chat ended. A run under way hears of it after its next tool calls; an idle chat starts
   * a turn for it.
   */
  workFinished(threadId: string) {
    if (!this.isBusy(threadId)) {
      this.wakes.schedule(threadId);
    }
  }

  /** Whether finished background work starts a turn here. */
  canWake(threadId: string): boolean {
    return this.wakes.canWake(threadId);
  }

  /** Whether anything is about to happen that no chat's status shows: a run being prepared or recorded, or a wake-up on its way. */
  hasPendingWork(): boolean {
    return this.preparing.size > 0 || this.ending.size > 0 || this.wakes.hasPending();
  }

  /**
   * This user's container is closing. Waits for the runs being got ready and the turns being recorded, and for what they wrote.
   * No waiting message is sent and no chat is woken from now on; a run got ready meanwhile is left for the next start to find cut off.
   */
  async close(): Promise<void> {
    this.isClosing = true;
    this.wakes.cancelAll();
    const waitedFor = new Set<string>();
    while (this.unfinished.size > 0) {
      for (const threadId of this.unfinished.values()) {
        waitedFor.add(threadId);
      }

      await Promise.allSettled([...this.unfinished.keys()]);
    }

    await Promise.all([...waitedFor].map((threadId) => this.deps.sessions.flush(threadId)));
  }

  /** Chats whose last run is still being recorded. */
  private ending = new Set<string>();

  /**
   * Work for a chat: it takes what the caller lent for it (a key, say), and runs inside the chat, so the model the chat uses and what
   * its calls need are the chat's, whoever started the work.
   */
  private inChat<Result>(threadId: string, work: () => Result): Result {
    this.deps.access?.adopt(threadId);

    return runInThread(threadId, work);
  }

  /** A message from the user starts a run. False when it cannot: the message is not in the chat then, which shows why. */
  start(threadId: string, text: string, atts: Attachment[] = []): boolean {
    return this.inChat(threadId, () => this.startTurn(threadId, text, atts));
  }

  private startTurn(threadId: string, text: string, atts: Attachment[]): boolean {
    const { threads, sessions, agent, attachments } = this.deps;
    if (this.isClosing || !this.hasModel(threadId)) {
      return false;
    }

    this.wakes.reset(threadId);
    const captured = this.snapshotHooked(threadId);
    const model = captured.model;
    const emit = this.emitter(threadId);
    const previousModel = threads.cached(threadId)?.model;
    if (previousModel && previousModel !== model) {
      void threads.setModel(threadId, model);
      emit({ type: 'model_change', from: previousModel, to: model });
    }

    const prep = { cancelled: false };
    this.preparing.set(threadId, prep);
    const settle = this.holdClosing(threadId);
    const prepare = async () => {
      if (prep.cancelled) {
        return;
      }

      const files = await attachments.resolve(atts);
      if (prep.cancelled) {
        return;
      }

      const checkpointId = await agent.latestCheckpointId(threadId);
      const itemId = await sessions.user(threadId, text, { attachments: files, checkpointId });
      this.recorder.begin(threadId, itemId);
      // Name the thread from its first user message right away, without waiting for the reply (once per thread per session).
      if (!this.titled.has(threadId) && (await threads.canRetitle(threadId))) {
        this.titled.add(threadId);
        const prompt = splitQuotes(text).question || files[0]?.name || text;
        void generateThreadTitle(this.deps, threadId, { model, prompt }, emit);
      }

      if (prep.cancelled) {
        return;
      }

      const opts = await this.optionsFor(threadId, captured, prep);
      if (opts && !prep.cancelled) {
        await this.prepareAndSend({ ...opts, model }, { prep, settle, itemId, text, files }, emit);
      }
    };

    this.enqueueAction(threadId, () =>
      prepare()
        .catch((error) => this.failPreparing(threadId, prep, error))
        .finally(settle)
    );

    return true;
  }

  /** Everything between the user's message being recorded and the agent getting it. Whatever goes wrong here ends the run with an error. */
  private async prepareAndSend(
    opts: RunOptions,
    { prep, settle, itemId, text, files }: { prep: { cancelled: boolean }; settle: () => void; itemId: number; text: string; files: Attachment[] },
    emit: (ev: AgentEvent) => void
  ) {
    const { threadId } = opts;
    let content: string | unknown[];
    try {
      content = await this.deps.attachments.content(text, files);
      if (prep.cancelled) {
        return;
      }

      const { notes, told } = notesForTurn(this.deps, threadId);
      if (notes.length) {
        const note = notes.join('\n');
        content = typeof content === 'string' ? `${content}\n\n${note}` : [...content, { type: 'text', text: note }];
      }

      await this.recorder.recordStart(threadId, itemId, opts);

      if (prep.cancelled) {
        return;
      }

      told();
    } catch (e) {
      return this.failPreparing(threadId, prep, e);
    }

    this.preparing.delete(threadId);
    settle();
    if (!this.isClosing) {
      await this.deps.agent.send(opts, content, emit);
    }
  }

  /**
   * Starts a turn with no message from the user, to tell the agent what finished. Never in a chat that was stopped or failed:
   * that waits for the user.
   */
  private wake(threadId: string) {
    this.inChat(threadId, () => this.wakeTurn(threadId));
  }

  private wakeTurn(threadId: string) {
    const { settings, threads, sessions } = this.deps;
    // The chat may have been deleted while the wake-up was waiting.
    if (!threads.cached(threadId)) {
      return;
    }

    const { status, queue } = sessions.snapshot(threadId).state;
    const isFree = !this.isBusy(threadId) && !this.ending.has(threadId) && status === 'idle' && !queue?.paused;
    const { news } = finishedWorkFor(this.deps, threadId);
    if (this.isClosing || !isFree || !news.length || !settings.activeModel || this.deps.access?.refusal(threadId)) {
      return;
    }

    const emit = this.emitter(threadId);
    const prep = { cancelled: false };
    this.preparing.set(threadId, prep);
    this.wakes.count(threadId);
    emit({ type: 'wake', finished: news });
    this.startUnprompted(threadId, prep, emit);
  }

  /** Gets a turn that no message started ready, and sends it to the agent. */
  private startUnprompted(threadId: string, prep: { cancelled: boolean }, emit: (ev: AgentEvent) => void, preface?: string) {
    const settle = this.holdClosing(threadId);
    void this.optionsFor(threadId, undefined, prep)
      .then((options) => {
        if (options && !prep.cancelled) {
          return this.prepareAndWake(options, { prep, settle, preface }, emit);
        }
      })
      .finally(settle);
  }

  /**
   * Carries on a run that was cut off (the server restarted, another server took the chat, or the computer went away): a turn with no
   * message from the user, telling the model that its last step may not have finished. Nothing happens for a chat that is not in that state.
   */
  resumeLost(threadId: string): boolean {
    return this.inChat(threadId, () => this.resumeLostTurn(threadId));
  }

  private resumeLostTurn(threadId: string): boolean {
    const { threads, settings, sessions } = this.deps;
    const { state } = sessions.snapshot(threadId);
    if (
      this.isClosing ||
      !threads.cached(threadId) ||
      this.isBusy(threadId) ||
      state.status !== 'stopped' ||
      !state.isLost ||
      this.isRefused(threadId) ||
      !settings.activeModel
    ) {
      return false;
    }

    const emit = this.emitter(threadId);
    const prep = { cancelled: false };
    this.preparing.set(threadId, prep);
    this.startUnprompted(threadId, prep, emit, RESUME_PREFACE);

    return true;
  }

  /** The user decided on a tool call the run was waiting on. */
  resume(threadId: string, decisions: Decision[]) {
    this.inChat(threadId, () => this.resumeTurn(threadId, decisions));
  }

  private resumeTurn(threadId: string, decisions: Decision[]) {
    if (this.isRefused(threadId)) {
      return;
    }

    const emit = this.emitter(threadId);
    const requests = pendingApproval(this.deps.sessions.snapshot(threadId).state)?.requests ?? [];
    const agentDecisions: AgentDecision[] = [];
    for (const [index, decision] of decisions.entries()) {
      if (decision.type !== 'edit') {
        agentDecisions.push(decision);
        continue;
      }

      const request = requests[index];
      if (!request) {
        return this.fail(threadId, 'The tool call you edited is no longer waiting for approval.');
      }

      agentDecisions.push({ type: 'edit', editedAction: { name: request.call.name, args: decision.args } });
    }

    const captured = this.snapshotHooked(threadId);
    this.deps.hooks?.onAnswers?.(threadId, requests, decisions);
    emit({ type: 'decision', decisions });
    this.enqueueAction(threadId, async () => {
      rememberForChat(this.deps.networkApprovals, { threadId, requests, decisions });
      for (const decision of decisions) {
        if (decision.type === 'approve' && decision.alwaysAllow) {
          await this.deps.projects.allowCommand(threadId, decision.alwaysAllow);
        }
      }

      const opts = await this.optionsFor(threadId, captured);
      if (opts) {
        await this.deps.agent.resume(opts, agentDecisions, emit);
      }
    });
  }

  /** The user answered the agent's questions (null: skipped). */
  answer(threadId: string, callId: string, answers: AskAnswer[] | null) {
    this.inChat(threadId, () => this.answerTurn(threadId, callId, answers));
  }

  private answerTurn(threadId: string, callId: string, answers: AskAnswer[] | null) {
    if (this.isRefused(threadId)) {
      return;
    }

    const emit = this.emitter(threadId);
    const captured = this.snapshotHooked(threadId);
    emit({ type: 'answered', callId, answers });
    this.enqueueAction(threadId, async () => {
      const opts = await this.optionsFor(threadId, captured);
      if (opts) {
        await this.deps.agent.answer(opts, answers, emit);
      }
    });
  }

  /** A run waiting on the user is paused, so it is let go first (the approval rejected, the question skipped), then stopped. */
  stop(threadId: string) {
    this.sendingNow.delete(threadId);
    this.wakes.cancel(threadId);
    this.halt(threadId);
  }

  /** Whether a chat is between steps of a run, or has one going: a message sent now would start a second run. */
  isBusy(threadId: string): boolean {
    const status = this.deps.sessions.snapshot(threadId).state.status;

    return this.preparing.has(threadId) || status === 'running' || status === 'approval';
  }

  /** A message for a sub-agent that is at work. False when it is not, or the queue is full. */
  messageSubagent(threadId: string, task: string, text: string): boolean {
    const { sessions } = this.deps;
    const state = findTask(sessions.snapshot(threadId).state, task)?.state;
    const isWorking = this.isBusy(threadId) && (state === 'running' || state === 'waiting');

    return isWorking && !!text.trim() && sessions.enqueue(threadId, text, [], task);
  }

  /** A message a sub-agent never got is for the chat's agent from now on: it waits its turn, or goes now if the agent is free. */
  releaseToChat(threadId: string, id: string) {
    this.deps.access?.adopt(threadId);
    this.deps.sessions.release(threadId, id);
    const { status } = this.deps.sessions.snapshot(threadId).state;
    if (!this.isBusy(threadId) && status !== 'approval') {
      this.sendTaken(threadId, id);
    }
  }

  /** Stop what is running and send this waiting message now. The others stay as they were. */
  sendNow(threadId: string, id: string): 'sent' | 'missingModel' | 'missingMessage' {
    const st = this.deps.sessions.snapshot(threadId).state;
    if (!st.queue?.items.some((item) => item.id === id)) {
      return 'missingMessage';
    }

    this.deps.access?.adopt(threadId);
    if (!this.deps.settings.activeModel) {
      return 'missingModel';
    }

    if (st.status !== 'running' && st.status !== 'approval') {
      return this.sendTaken(threadId, id) ? 'sent' : 'missingMessage';
    }

    this.sendingNow.set(threadId, id);
    this.halt(threadId);

    return 'sent';
  }

  private halt(threadId: string) {
    const prep = this.preparing.get(threadId);
    if (prep) {
      prep.cancelled = true;
      this.preparing.delete(threadId);

      return this.emitter(threadId)({ type: 'run_end', threadId, reason: 'stopped' });
    }

    const st = this.deps.sessions.snapshot(threadId).state;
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

      this.enqueueAction(threadId, async () => {
        this.deps.agent.stop(threadId);
      });

      return;
    }

    this.deps.agent.stop(threadId);
  }

  /** Summarize the chat's earlier messages now. */
  compact(threadId: string) {
    this.inChat(threadId, () => this.compactTurn(threadId));
  }

  private compactTurn(threadId: string) {
    if (!this.hasModel(threadId)) {
      return;
    }

    this.enqueueAction(threadId, async () => {
      // It takes the chat's lease like a run: what the turn before it left to save goes first.
      await this.deps.sessions.flush(threadId);
      const opts = await this.optionsFor(threadId);
      if (opts) {
        await this.deps.agent.compact(opts, this.emitter(threadId));
      }
    });
  }

  /** The user lifted the pause on the waiting messages: send the next one. */
  resumeQueue(threadId: string) {
    this.inChat(threadId, () => void this.drain(threadId, true));
  }

  /** What a feature changes about a chat's runs, over the chat's own choices. */
  private hookedOptions(hooked: RunOverrides | undefined, { chosen, mode }: { chosen: PermissionMode | null | undefined; mode: ThreadMode }) {
    const { settings } = this.deps;
    // A feature that gave the chat a part or a model of its own keeps it: Orchestrator is for the app's own assistant.
    const isOrchestrated = mode === 'code' && !!settings.orchestrator?.isOn && !hooked?.model && !hooked?.role;

    return {
      promptExtra: hooked?.promptExtra,
      // An agent whose feature chose a model for it runs on that; the chat's model is the default.
      model: hooked?.model || chatModelOf(settings, mode),
      isOrchestrated,
      permission: capped(hooked?.permission ?? chosen ?? settings.permissionMode, hooked?.permissionCap),
      role: hooked?.role
    };
  }

  private readonly actionChains = new Map<string, Promise<void>>();

  private enqueueAction(threadId: string, fn: () => Promise<void>): void {
    const prev = this.actionChains.get(threadId) ?? Promise.resolve();
    const next = prev.then(fn, fn).finally(() => {
      if (this.actionChains.get(threadId) === next) {
        this.actionChains.delete(threadId);
      }
    });
    this.actionChains.set(threadId, next);
  }

  /** Where the chat works and what its project tells the agent. Fails the run with a plain message if the folder is gone. */
  private snapshotHooked(threadId: string) {
    const row = this.deps.threads.cached(threadId);
    const mode: ThreadMode = row?.mode ?? 'work';
    const hooked = this.deps.hooks?.options?.(threadId);

    return { mode, ...this.hookedOptions(hooked, { chosen: row?.permission, mode }) };
  }

  private modelFor(threadId: string): string {
    return this.snapshotHooked(threadId).model;
  }

  /** Where the chat works and what its project tells the agent. Fails the run with a plain message if the folder is gone. */
  private async optionsFor(threadId: string, captured?: ReturnType<RunCoordinator['snapshotHooked']>, preparation?: { cancelled: boolean }) {
    const { projects, settings } = this.deps;
    try {
      const hookState = captured ?? this.snapshotHooked(threadId);
      const added = await projects.foldersOf(threadId);
      const folders = added.readOnly ? [] : added.folders;

      return {
        threadId,
        ...hookState,
        workspace: await projects.rootOf(threadId),
        folders: added.folders,
        readOnlyFolders: added.readOnly,
        missingFolders: added.missing,
        instructions: await projects.instructionsOf(threadId),
        sandbox: threadSandbox(settings, this.deps.threads)(threadId),
        steer: (task?: string) => (task ? this.steerer.steerSubagent(threadId, task) : this.steerer.steer(threadId, folders))
      };
    } catch (error) {
      if (preparation) {
        this.failPreparing(threadId, preparation, error);
      } else {
        this.fail(threadId, errorMessage(error));
      }

      return null;
    }
  }

  private emitter(threadId: string) {
    return (ev: AgentEvent) => {
      const edited = ev.type === 'tool_start' && editedPath(ev.call.name, ev.call.args);
      if (edited) {
        void snapshotEditedFile(this.deps, threadId, edited);
      }

      this.deps.sessions.emit(threadId, ev);
      this.deps.hooks?.onEvent?.(threadId, ev);
      const outcome = turnOutcome(ev);
      if (outcome) {
        this.deps.onTurnEnd?.(threadId, outcome, lastTextOf(this.deps.sessions, threadId, ev));
        // After the app's own end-of-turn work, which records what the chat last said: the hooks read it.
        this.deps.hooks?.onTurnEnd?.(threadId, outcome);
      }

      if (ev.type === 'run_end' || ev.type === 'error') {
        // Before the next waiting message is sent, so the summary stays with its own turn.
        this.ending.add(threadId);
        const settle = this.holdClosing(threadId);
        // In the chat's queue: a message sent meanwhile waits, since its run takes the lease that this turn's writes still carry.
        this.enqueueAction(threadId, () =>
          this.recorder
            .end(threadId, ev)
            .finally(() => {
              this.ending.delete(threadId);
              // The chat goes quiet when nothing is sent next: what it was lent for the turn goes with it.
              if (!this.drain(threadId)) {
                this.deps.access?.release(threadId);
              }
            })
            .finally(settle)
        );
      }
    };
  }

  /** Whether the chat cannot run for lack of something it was lent (and says so in the chat). */
  private isRefused(threadId: string): boolean {
    const refusal = this.deps.access?.refusal(threadId);
    if (!refusal) {
      return false;
    }

    debugKeySharing('run refused: what the chat was lent is gone', { threadId });
    this.fail(threadId, refusal);

    return true;
  }

  private hasModel(threadId: string): boolean {
    if (this.isRefused(threadId)) {
      return false;
    }

    if (!this.deps.settings.activeModel) {
      debugKeySharing('run refused: no model is chosen for this session', { threadId });
      this.fail(threadId, NO_MODEL);

      return false;
    }

    return true;
  }

  private sendTaken(threadId: string, id: string): boolean {
    if (this.isClosing || !this.hasModel(threadId)) {
      return false;
    }

    const item = this.deps.sessions.take(threadId, id);
    if (item) {
      this.start(threadId, item.text, item.attachments);
    }

    return !!item;
  }

  /** A run could not be got ready. The chat is free again; a run stopped meanwhile has already ended, and a newer one may be getting ready. */
  private failPreparing(threadId: string, preparation: { cancelled: boolean }, error: unknown) {
    if (preparation.cancelled) {
      return;
    }

    this.preparing.delete(threadId);
    this.fail(threadId, errorMessage(error));
  }

  private fail(threadId: string, message: string) {
    this.emitter(threadId)({ type: 'error', message });
  }

  private canDrain(threadId: string, queue: Queue | undefined, isReady: boolean) {
    return !isReady || !queue || !forChat(queue).length || this.hasModel(threadId);
  }

  /** The run ended: send the message asked for now, or else the next one waiting unless a stop or error paused the queue. */
  private drain(threadId: string, resumed = false): boolean {
    const st = this.deps.sessions.snapshot(threadId).state;
    if (st.status !== 'running' && st.status !== 'approval') {
      for (const i of st.queue?.items ?? []) {
        this.handed.delete(i.id);
      }

      const now = this.sendingNow.get(threadId);
      this.sendingNow.delete(threadId);
      if (now && this.sendTaken(threadId, now)) {
        return true;
      }
    }

    if (this.isClosing) {
      return false;
    }

    // Check before taking the message. The error path pauses the intact queue on the next drain.
    if (!this.canDrain(threadId, st.queue, resumed || (st.status === 'idle' && !st.queue?.paused))) {
      return false;
    }

    const next = this.deps.sessions.takeNext(threadId, resumed);
    if (next) {
      this.start(threadId, next.text, next.attachments);

      return true;
    }

    // Something may have finished after the run last looked.
    this.wakes.schedule(threadId);

    return false;
  }
}
