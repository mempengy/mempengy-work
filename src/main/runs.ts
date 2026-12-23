import { recordAccessAnswers } from './computer/access';
import type { Attachment } from '../shared/attachments';
import type { AgentEvent, AskAnswer, Decision, PermissionMode, RunOptions, Steer } from '../shared/events';
import { type RunOverrides, capped } from './run-hooks';
import { splitQuotes } from '../shared/quotes';
import { findTask, pendingApproval, pendingAsk } from '../shared/transcript';
import { forChat } from '../shared/queue';
import { errorMessage } from '../shared/errors';
import { editedPath } from '../shared/policy';
import { RunTurns, NO_MODEL, turnOutcome } from './run-turns';
import { threadSandbox } from './thread-sandbox';

export { type RunDeps } from './run-turns';

/**
 * Starts, continues and stops the agent's runs. Every event a run produces goes to the chat's session, which saves it and
 * shows it to the windows. Messages sent meanwhile join the run after its next tool calls; any still waiting when it ends
 * are sent next, one at a time.
 */
export class RunCoordinator extends RunTurns {
  /** A message from the user starts a run. False when it cannot: the message is not in the chat then, which shows why. */
  start(threadId: string, text: string, atts: Attachment[] = []): boolean {
    const { settings, threads, sessions, agent, attachments } = this.deps;
    if (!settings.activeModel) {
      this.fail(threadId, NO_MODEL);

      return false;
    }

    const opts = this.optionsFor(threadId);
    if (!opts) {
      return false;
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

    const itemId = sessions.user(threadId, text, { attachments: files, checkpointId });
    this.recorder.begin(threadId, itemId);
    const prep = { cancelled: false };
    this.preparing.set(threadId, prep);
    // Name the thread from its first user message right away, without waiting for the reply (once per thread per session).
    if (!this.titled.has(threadId) && threads.canRetitle(threadId)) {
      this.titled.add(threadId);
      const prompt = splitQuotes(text).question || files[0]?.name || text;
      void this.generateTitle(threadId, { model, prompt }, emit);
    }

    void this.prepareAndSend({ ...opts, model }, { prep, itemId, text, files }, emit);

    return true;
  }

  /** Everything between the user's message being recorded and the agent getting it. Whatever goes wrong here ends the run with an error. */
  private async prepareAndSend(
    opts: RunOptions,
    { prep, itemId, text, files }: { prep: { cancelled: boolean }; itemId: number; text: string; files: Attachment[] },
    emit: (ev: AgentEvent) => void
  ) {
    const { threadId } = opts;
    let content: string | unknown[];
    try {
      content = await this.deps.attachments.content(text, files);
      if (prep.cancelled) {
        return;
      }

      const { notes, told } = this.notesFor(threadId);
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
      // A stopped run has already ended, and a newer one may be getting ready.
      if (prep.cancelled) {
        return;
      }

      this.preparing.delete(threadId);

      return this.fail(threadId, errorMessage(e));
    }

    this.preparing.delete(threadId);
    await this.deps.agent.send(opts, content, emit);
  }

  /** The user decided on a tool call the run was waiting on. */
  resume(threadId: string, decisions: Decision[]) {
    const opts = this.optionsFor(threadId);
    if (!opts) {
      return;
    }

    const emit = this.emitter(threadId);
    const requests = pendingApproval(this.deps.sessions.snapshot(threadId).state)?.requests ?? [];
    recordAccessAnswers(this.deps.computerAccess, { threadId, requests, decisions });
    if (decisions.some((decision) => decision.type !== 'reject' && decision.scope === 'chat')) {
      this.deps.networkApprovals.allow(threadId);
    }

    for (const decision of decisions) {
      if (decision.type === 'approve' && decision.alwaysAllow) {
        this.deps.projects.allowCommand(threadId, decision.alwaysAllow);
      }
    }

    emit({ type: 'decision', decisions });
    void this.deps.agent.resume(opts, decisions, emit);
  }

  /** The user answered the agent's questions (null: skipped). */
  answer(threadId: string, callId: string, answers: AskAnswer[] | null) {
    const opts = this.optionsFor(threadId);
    if (!opts) {
      return;
    }

    const emit = this.emitter(threadId);
    emit({ type: 'answered', callId, answers });
    void this.deps.agent.answer(opts, answers, emit);
  }

  /** A run waiting on the user is paused, so it is let go first (the approval rejected, the question skipped), then stopped. */
  stop(threadId: string) {
    this.sendingNow.delete(threadId);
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
    this.deps.sessions.release(threadId, id);
    const { status } = this.deps.sessions.snapshot(threadId).state;
    if (!this.isBusy(threadId) && status !== 'approval') {
      this.sendTaken(threadId, id);
    }
  }

  /** Stop what is running and send this waiting message now. The others stay as they were. */
  sendNow(threadId: string, id: string) {
    const st = this.deps.sessions.snapshot(threadId).state;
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
    }

    this.deps.agent.stop(threadId);
  }

  /** Summarize the chat's earlier messages now. */
  compact(threadId: string) {
    if (!this.deps.settings.activeModel) {
      return this.fail(threadId, NO_MODEL);
    }

    const opts = this.optionsFor(threadId);
    if (opts) {
      void this.deps.agent.compact(opts, this.emitter(threadId));
    }
  }

  /** The user lifted the pause on the waiting messages: send the next one. */
  resumeQueue(threadId: string) {
    this.drain(threadId, true);
  }

  /** What a feature changes about a chat's runs, over the chat's own choices. */
  private hookedOptions(hooked: RunOverrides | undefined, chosen: PermissionMode | null | undefined) {
    const { settings } = this.deps;

    return {
      promptExtra: hooked?.promptExtra,
      // An agent whose feature chose a model for it runs on that; the chat's model is the default.
      model: hooked?.model || settings.activeModel,
      permission: capped(hooked?.permission ?? chosen ?? settings.permissionMode, hooked?.permissionCap),
      role: hooked?.role
    };
  }

  /** Where the chat works and what its project tells the agent. Fails the run with a plain message if the folder is gone. */
  private optionsFor(threadId: string) {
    const { projects, settings } = this.deps;
    try {
      const row = this.deps.threads.get(threadId);
      const mode = row?.mode ?? 'work';
      const added = projects.foldersOf(threadId);
      const folders = added.readOnly ? [] : added.folders;
      const hooked = this.deps.hooks?.options?.(threadId);

      return {
        threadId,
        ...this.hookedOptions(hooked, row?.permission),
        workspace: projects.rootOf(threadId),
        folders: added.folders,
        readOnlyFolders: added.readOnly,
        missingFolders: added.missing,
        instructions: projects.instructionsOf(threadId),
        sandbox: threadSandbox(settings, this.deps.threads)(threadId),
        mode,
        steer: (task?: string) => (task ? this.steerSubagent(threadId, task) : this.steer(threadId, folders))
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
    const { sessions, attachments, agent, projects } = this.deps;
    const queue = sessions.snapshot(threadId).state.queue;
    const paused = !queue || queue.paused || this.sendingNow.has(threadId);
    const waiting = paused ? [] : forChat(queue).filter((i) => !this.handed.has(i.id));
    // Messages other chats sent to this one while it was running join it here, as the user's queued messages do.
    const inbox = this.deps.hooks?.inbox?.(threadId) ?? [];
    if (!waiting.length && !inbox.length) {
      return [];
    }

    for (const i of waiting) {
      this.handed.add(i.id);
    }

    const captured = await this.recorder.capture(threadId, projects.rootOf(threadId), folders);
    const checkpointId = agent.latestCheckpointId(threadId);
    const join = (text: string, files: Attachment[]) =>
      this.recorder.joinMessage(threadId, sessions.user(threadId, text, { attachments: files, checkpointId }), captured);
    const fromUsers = await Promise.all(
      waiting.map(async (waitingRun) => {
        const files = attachments.resolve(waitingRun.attachments);

        return {
          content: await attachments.content(waitingRun.text, files),
          record: () => {
            sessions.take(threadId, waitingRun.id);
            this.handed.delete(waitingRun.id);
            join(waitingRun.text, files);
          }
        };
      })
    );
    const fromInbox: Steer[] = inbox.map((text) => ({ content: text, record: () => join(text, []) }));

    return [...fromUsers, ...fromInbox];
  }

  /**
   * The waiting messages for one sub-agent. A paused queue does not hold them: the pause is about what the chat's agent is sent
   * next. They go into the sub-agent's trace, not the transcript, so they are no point to rewind to.
   */
  private async steerSubagent(threadId: string, task: string): Promise<Steer[]> {
    const { sessions } = this.deps;
    const queue = sessions.snapshot(threadId).state.queue;
    if (!queue || this.sendingNow.has(threadId)) {
      return [];
    }

    const waiting = queue.items.filter((item) => item.to === task && !this.handed.has(item.id));

    return waiting.map((item) => {
      this.handed.add(item.id);

      return {
        content: item.text,
        record: () => {
          sessions.take(threadId, item.id);
          this.handed.delete(item.id);
          this.emitter(threadId)({ type: 'sub_message', task, text: item.text });
        }
      };
    });
  }

  private emitter(threadId: string) {
    return (ev: AgentEvent) => {
      const edited = ev.type === 'tool_start' && editedPath(ev.call.name, ev.call.args);
      if (edited) {
        this.snapshotFile(threadId, edited);
      }

      this.deps.sessions.emit(threadId, ev);
      this.deps.hooks?.onEvent?.(threadId, ev);
      const outcome = turnOutcome(ev);
      if (outcome) {
        this.deps.onTurnEnd?.(threadId, outcome, this.lastText(threadId, ev));
        // After the app's own end-of-turn work, which records what the chat last said: the hooks read it.
        this.deps.hooks?.onTurnEnd?.(threadId, outcome);
      }

      if (ev.type === 'run_end' || ev.type === 'error') {
        // Before the next waiting message is sent, so the summary stays with its own turn.
        void this.recorder.end(threadId, ev).finally(() => this.drain(threadId));
      }
    };
  }

  private sendTaken(threadId: string, id: string): boolean {
    const item = this.deps.sessions.take(threadId, id);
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
    const st = this.deps.sessions.snapshot(threadId).state;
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

    const next = this.deps.sessions.takeNext(threadId, resumed);
    if (next) {
      this.start(threadId, next.text, next.attachments);
    }
  }
}
