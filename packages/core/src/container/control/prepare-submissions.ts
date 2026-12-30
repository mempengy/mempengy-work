// A message on its way to a chat (docs/container-contract.md, "Progress in the window"): the first message prepares the container
// and project while consecutive messages and "Send now" actions queue against the chat, and a stop pressed until then cancels it.
import { randomUUID } from 'node:crypto';
import type { Attachment } from '@mempengy/shared/attachments';
import { emptyQueue, enqueue, promote, type Queue } from '@mempengy/shared/queue';
import type { ChatDelta } from '@mempengy/shared/session';
import type { Cluster } from '../../cluster';
import type { ThreadData } from '../../data/types';
import { runAsOwner } from '../../ownership';
import { PREPARE_CHAT_CHANNEL } from '../protocol';
import type { ContainerHub, WindowCall } from './hub';
import type { ContainerHubParts } from './hub-parts';
import { isUndelivered } from './pending-calls';
import type { Submissions } from './submissions';

/** How often it is looked whether another server was told to stop. */
const STOP_CHECK_MS = 1000;
/** How often a container may be lost between being ready and being sent the message. */
const MAX_TRIES = 5;
const CANCEL_NOTICE = 'container:submissionCancel';

type Phase = 'session' | 'ready' | 'failed';

const keyOf = (ownerId: string, threadId: string) => JSON.stringify([ownerId, threadId]);

export interface SubmissionParts {
  answer: (request: WindowCall) => Promise<unknown>;
  hub: Pick<ContainerHub, 'call' | 'isLive'>;
  threads: Pick<ThreadData, 'get' | 'meta' | 'setQueue'>;
  submissions: Submissions;
  cluster?: Cluster;
  send: ContainerHubParts['sendToWindows'];
}

/** The usual message queue still takes the message. Before it does, `chat:submit` and `queue:sendNow` wait here and `agent:stop` ends the waiting. */
class SubmissionGate {
  /** The preparing under way at this server, which a stop here ends at once. */
  private readonly preparing = new Map<string, AbortController>();
  /** Serialises control-plane queue mutations per chat so rapid consecutive messages cannot overwrite each other. */
  private readonly queueChains = new Map<string, Promise<unknown>>();
  /** Queued item IDs already promoted with `queue:sendNow` during the current preparation, so each goes after the previous one and repeats are no-ops. */
  private readonly promoted = new Map<string, Set<string>>();

  constructor(private readonly parts: SubmissionParts) {
    parts.cluster?.onNotice(CANCEL_NOTICE, (body) => {
      const { ownerId, threadId } = body as { ownerId: string; threadId: string };
      const key = keyOf(ownerId, threadId);
      this.promoted.delete(key);
      this.preparing.get(key)?.abort();
    });
  }

  async stop(ownerId: string, threadId: string): Promise<void> {
    await this.parts.submissions.cancel(ownerId, threadId);
    const key = keyOf(ownerId, threadId);
    this.promoted.delete(key);
    this.preparing.get(key)?.abort();
    this.parts.cluster?.publishNotice(CANCEL_NOTICE, { ownerId, threadId });
  }

  async submit(request: WindowCall, threadId: string): Promise<unknown> {
    const { threads, submissions } = this.parts;
    const { ownerId } = request;
    if (!(await runAsOwner(ownerId, () => threads.get(threadId)))) {
      return 'notSent';
    }

    const submissionId = await submissions.begin(ownerId, threadId);
    if (!submissionId) {
      return this.enqueueWhileStarting(ownerId, threadId, request);
    }

    return this.runPrepared(request, threadId, submissionId, 'notSent');
  }

  async sendNow(request: WindowCall, threadId: string): Promise<unknown> {
    const { threads, submissions } = this.parts;
    const { ownerId } = request;
    if (!(await runAsOwner(ownerId, () => threads.get(threadId)))) {
      return 'missingMessage';
    }

    const queuedId = typeof request.args[1] === 'string' ? request.args[1] : '';
    if (!queuedId) {
      return 'missingMessage';
    }

    const submissionId = await submissions.begin(ownerId, threadId);
    if (!submissionId) {
      return this.promoteWhileStarting(ownerId, threadId, queuedId);
    }

    return this.runPrepared(request, threadId, submissionId, 'missingMessage');
  }

  async syncQueueAtRest(ownerId: string, threadId: string): Promise<void> {
    if (await this.parts.hub.isLive(ownerId)) {
      return;
    }

    const { queue } = await runAsOwner(ownerId, () => this.parts.threads.meta(threadId));
    this.sendQueue(ownerId, threadId, queue ?? emptyQueue());
  }

  private async runPrepared(request: WindowCall, threadId: string, firstSubmissionId: string, cancelledResult: unknown): Promise<unknown> {
    const { answer, submissions } = this.parts;
    const { ownerId } = request;
    const tell = this.tellPhases(ownerId, threadId);
    let submissionId: string | undefined = firstSubmissionId;
    for (let tries = 1; ; tries++) {
      try {
        const activeId = submissionId ?? (await submissions.begin(ownerId, threadId));
        submissionId = undefined;
        if (!activeId) {
          return cancelledResult;
        }

        const isWanted = await this.prepare(request, threadId, activeId, tell);
        if (!isWanted) {
          return cancelledResult;
        }

        return await answer({ ...request, isSentNow: true });
      } catch (error) {
        submissionId = undefined;
        // A container lost between being ready and being sent the message never had it, so the next one is prepared.
        if (!isUndelivered(error) || tries === MAX_TRIES) {
          tell('failed');
          throw error;
        }
      }
    }
  }

  private enqueueWhileStarting(ownerId: string, threadId: string, request: WindowCall): Promise<'queued' | 'queueFull' | 'notSent'> {
    const rawText = typeof request.args[1] === 'string' ? request.args[1] : '';
    const attachments = Array.isArray(request.args[2]) ? (request.args[2] as Attachment[]) : [];
    const text = rawText.trim();
    if (!text && !attachments.length) {
      return Promise.resolve('notSent');
    }

    return this.inQueue(ownerId, threadId, async () =>
      runAsOwner(ownerId, async () => {
        const { queue } = await this.parts.threads.meta(threadId);
        const next = enqueue(queue ?? emptyQueue(), { id: randomUUID(), text, attachments });
        if (!next) {
          return 'queueFull' as const;
        }

        await this.parts.threads.setQueue(threadId, next);
        this.sendQueue(ownerId, threadId, next);

        return 'queued' as const;
      })
    );
  }

  private promoteWhileStarting(ownerId: string, threadId: string, queuedId: string): Promise<'sent' | 'missingMessage'> {
    const key = keyOf(ownerId, threadId);

    return this.inQueue(ownerId, threadId, async () =>
      runAsOwner(ownerId, async () => {
        const { queue } = await this.parts.threads.meta(threadId);
        const current = queue ?? emptyQueue();
        const promotedIds = this.promoted.get(key) ?? new Set<string>();
        if (promotedIds.has(queuedId)) {
          return current.items.some((item) => item.id === queuedId) ? ('sent' as const) : ('missingMessage' as const);
        }

        const next = promote(current, queuedId, promotedIds.size);
        if (!next) {
          return 'missingMessage' as const;
        }

        promotedIds.add(queuedId);
        this.promoted.set(key, promotedIds);
        await this.parts.threads.setQueue(threadId, next);
        this.sendQueue(ownerId, threadId, next);

        return 'sent' as const;
      })
    );
  }

  private inQueue<Result>(ownerId: string, threadId: string, work: () => Promise<Result>): Promise<Result> {
    const key = keyOf(ownerId, threadId);
    const previous = this.queueChains.get(key) ?? Promise.resolve();
    const next = previous.then(work, work);
    const tracked = next.finally(() => {
      if (this.queueChains.get(key) === tracked) {
        this.queueChains.delete(key);
      }
    });
    this.queueChains.set(key, tracked);

    return next;
  }

  private sendQueue(ownerId: string, threadId: string, queue: Queue): void {
    const at = Date.now();
    const delta: ChatDelta = { threadId, at, seq: 0, transient: true, item: { kind: 'queue', queue } };
    this.parts.send(ownerId, null, 'chat:delta', delta);
  }

  /** Tells the user's windows each phase of one message, once. */
  private tellPhases(ownerId: string, threadId: string): (phase: Phase) => void {
    let last: Phase | undefined;

    return (phase) => {
      if (phase === last) {
        return;
      }

      last = phase;
      const at = Date.now();
      const delta: ChatDelta = { threadId, at, seq: 0, transient: true, item: { kind: 'event', event: { type: 'workspace_status', phase, at } } };
      this.parts.send(ownerId, null, 'chat:delta', delta);
    };
  }

  /** Waits until the container has the project ready. False when the message is not to be sent. */
  private async prepare({ ownerId, senderId }: WindowCall, threadId: string, submissionId: string, tell: (phase: Phase) => void): Promise<boolean> {
    const { hub, submissions } = this.parts;
    const controller = new AbortController();
    const key = keyOf(ownerId, threadId);
    this.preparing.set(key, controller);
    const stopWatching = this.watchForStop(ownerId, threadId, submissionId, controller);
    try {
      const onWait = () => tell('session');
      if (!(await hub.isLive(ownerId))) {
        onWait();
      }

      await hub.call({
        ownerId,
        senderId,
        channel: PREPARE_CHAT_CHANNEL,
        args: [threadId],
        signal: controller.signal,
        isRepeatable: true,
        onWait
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        await submissions.finish(ownerId, threadId, submissionId);
        this.promoted.delete(key);
        throw error;
      }
    } finally {
      stopWatching();
      if (this.preparing.get(key) === controller) {
        this.preparing.delete(key);
      }
    }

    // The last look, in one step with the end of the preparing: a stop after this one stops the turn.
    const isWanted = await submissions.finish(ownerId, threadId, submissionId);
    this.promoted.delete(key);
    tell('ready');

    return isWanted;
  }

  /** Looks whether another server was told to stop, which also says that this one still prepares the message. */
  private watchForStop(ownerId: string, threadId: string, submissionId: string, controller: AbortController): () => void {
    const watch = setInterval(() => {
      this.parts.submissions.isWanted(ownerId, threadId, submissionId).then(
        (isWanted) => isWanted || controller.abort(),
        (error: unknown) => console.warn('[containers] Could not see whether a message was stopped:', error)
      );
    }, STOP_CHECK_MS);

    return () => clearInterval(watch);
  }
}

export function prepareSubmissions(parts: SubmissionParts) {
  const gate = new SubmissionGate(parts);

  return async (request: WindowCall) => {
    const {
      ownerId,
      channel,
      args: [threadId]
    } = request;
    if (typeof threadId !== 'string') {
      return parts.answer(request);
    }

    if (channel === 'chat:submit') {
      return gate.submit(request, threadId);
    }

    if (channel === 'queue:sendNow') {
      return gate.sendNow(request, threadId);
    }

    if (channel === 'agent:stop') {
      await gate.stop(ownerId, threadId);
    }

    const result = await parts.answer(request);
    if (channel === 'queue:remove' || channel === 'queue:clear') {
      await gate.syncQueueAtRest(ownerId, threadId);
    }

    return result;
  };
}
