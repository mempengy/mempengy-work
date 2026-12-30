import type { Attachment } from '@mempengy/shared/attachments';
import type { AgentEvent, Steer } from '@mempengy/shared/events';
import { forChat } from '@mempengy/shared/queue';
import { finishedWorkFor, WAKE_PREFACE, type RunDeps } from './run-turns';
import type { TurnRecorder } from './turn-recorder';

export interface SteerState {
  deps: RunDeps;
  recorder: TurnRecorder;
  sendingNow: ReadonlyMap<string, string>;
  handed: Set<string>;
}

/** What joins a run that is under way: the user's waiting messages, other chats' messages and news of finished background work. */
export class RunSteerer {
  constructor(private readonly state: SteerState) {}

  /**
   * The waiting messages, for a run that is between steps. None while the queue is paused or the run is about to be stopped.
   * Each one's place in the transcript also marks the folders as they are now, so a rewind to it can put them back.
   */
  async steer(threadId: string, folders: string[]): Promise<Steer[]> {
    const { deps, recorder, sendingNow, handed } = this.state;
    const { sessions, attachments, agent, projects } = deps;
    const queue = sessions.snapshot(threadId).state.queue;
    const paused = !queue || queue.paused || sendingNow.has(threadId);
    const waiting = paused ? [] : forChat(queue).filter((item) => !handed.has(item.id));
    // Messages other chats sent to this one while it was running join it here, as the user's queued messages do.
    const inbox = deps.hooks?.inbox?.(threadId) ?? [];
    const finished = this.steerFinished(threadId);
    if (!waiting.length && !inbox.length) {
      return finished;
    }

    for (const item of waiting) {
      handed.add(item.id);
    }

    const captured = await recorder.capture(threadId, await projects.rootOf(threadId), folders);
    const checkpointId = await agent.latestCheckpointId(threadId);
    const join = (text: string, files: Attachment[]) => {
      void sessions.user(threadId, text, { attachments: files, checkpointId }).then((itemId) => recorder.joinMessage(threadId, itemId, captured));
    };

    const fromUsers = await Promise.all(
      waiting.map(async (waitingRun) => {
        const files = await attachments.resolve(waitingRun.attachments);

        return {
          content: await attachments.content(waitingRun.text, files),
          record: () => {
            sessions.take(threadId, waitingRun.id);
            handed.delete(waitingRun.id);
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
  async steerSubagent(threadId: string, task: string): Promise<Steer[]> {
    const { deps, sendingNow, handed } = this.state;
    const { sessions } = deps;
    const queue = sessions.snapshot(threadId).state.queue;
    if (!queue || sendingNow.has(threadId)) {
      return [];
    }

    const waiting = queue.items.filter((item) => item.to === task && !handed.has(item.id));

    return waiting.map((item) => {
      handed.add(item.id);

      return {
        content: item.text,
        record: () => {
          sessions.take(threadId, item.id);
          handed.delete(item.id);
          this.emit(threadId, { type: 'sub_message', task, text: item.text });
        }
      };
    });
  }

  /** What finished while a run was under way, to join it now. */
  private steerFinished(threadId: string): Steer[] {
    const { deps, sendingNow } = this.state;
    const { notes, news, told } = finishedWorkFor(deps, threadId);
    if (!news.length || sendingNow.has(threadId)) {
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
    this.state.deps.sessions.emit(threadId, ev);
    this.state.deps.hooks?.onEvent?.(threadId, ev);
  }
}
