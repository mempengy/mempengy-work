import type { Attachment } from '@mempengy/shared/attachments';
import type { AgentEvent, Steer } from '@mempengy/shared/events';
import { forChat } from '@mempengy/shared/queue';
import { RunTurns, WAKE_PREFACE } from './run-turns';

/** What joins a run that is under way: the user's waiting messages, other chats' messages and news of finished background work. */
export class RunSteering extends RunTurns {
  /**
   * The waiting messages, for a run that is between steps. None while the queue is paused or the run is about to be stopped.
   * Each one's place in the transcript also marks the folders as they are now, so a rewind to it can put them back.
   */
  protected async steer(threadId: string, folders: string[]): Promise<Steer[]> {
    const { sessions, attachments, agent, projects } = this.deps;
    const queue = sessions.snapshot(threadId).state.queue;
    const paused = !queue || queue.paused || this.sendingNow.has(threadId);
    const waiting = paused ? [] : forChat(queue).filter((i) => !this.handed.has(i.id));
    // Messages other chats sent to this one while it was running join it here, as the user's queued messages do.
    const inbox = this.deps.hooks?.inbox?.(threadId) ?? [];
    const finished = this.steerFinished(threadId);
    if (!waiting.length && !inbox.length) {
      return finished;
    }

    for (const i of waiting) {
      this.handed.add(i.id);
    }

    const captured = await this.recorder.capture(threadId, await projects.rootOf(threadId), folders);
    const checkpointId = await agent.latestCheckpointId(threadId);
    const join = (text: string, files: Attachment[]) => {
      void sessions.user(threadId, text, { attachments: files, checkpointId }).then((itemId) => this.recorder.joinMessage(threadId, itemId, captured));
    };
    const fromUsers = await Promise.all(
      waiting.map(async (waitingRun) => {
        const files = await attachments.resolve(waitingRun.attachments);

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

    return [...finished, ...fromUsers, ...fromInbox];
  }

  /**
   * The waiting messages for one sub-agent. A paused queue does not hold them: the pause is about what the chat's agent is sent
   * next. They go into the sub-agent's trace, not the transcript, so they are no point to rewind to.
   */
  protected async steerSubagent(threadId: string, task: string): Promise<Steer[]> {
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
          this.emit(threadId, { type: 'sub_message', task, text: item.text });
        }
      };
    });
  }

  /** What finished while a run was under way, to join it now. */
  private steerFinished(threadId: string): Steer[] {
    const { notes, news, told } = this.finishedWork(threadId);
    if (!news.length || this.sendingNow.has(threadId)) {
      return [];
    }

    return [
      {
        content: [WAKE_PREFACE, ...notes].join('\n'),
        record: () => {
          told();
          this.emit(threadId, { type: 'wake', finished: news });
        }
      }
    ];
  }

  /** An event of a chat, saved and passed to its features as a run's own events are. */
  private emit(threadId: string, ev: AgentEvent) {
    this.deps.sessions.emit(threadId, ev);
    this.deps.hooks?.onEvent?.(threadId, ev);
  }
}
