// A message on its way to a chat (docs/container-contract.md, "Progress in the window"): the draft stays in the window until the
// container and the project are ready, and a stop pressed until then, at whichever server, sends nothing.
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
  threads: Pick<ThreadData, 'get'>;
  submissions: Submissions;
  cluster?: Cluster;
  send: ContainerHubParts['sendToWindows'];
}

/** The usual message queue still takes the message. Before it does, `chat:submit` waits here and `agent:stop` ends the waiting. */
class SubmissionGate {
  /** The preparing under way at this server, which a stop here ends at once. */
  private readonly preparing = new Map<string, AbortController>();

  constructor(private readonly parts: SubmissionParts) {
    parts.cluster?.onNotice(CANCEL_NOTICE, (body) => {
      const { ownerId, threadId } = body as { ownerId: string; threadId: string };
      this.preparing.get(keyOf(ownerId, threadId))?.abort();
    });
  }

  async stop(ownerId: string, threadId: string): Promise<void> {
    await this.parts.submissions.cancel(ownerId, threadId);
    this.preparing.get(keyOf(ownerId, threadId))?.abort();
    this.parts.cluster?.publishNotice(CANCEL_NOTICE, { ownerId, threadId });
  }

  async submit(request: WindowCall, threadId: string): Promise<unknown> {
    const { answer, threads } = this.parts;
    const { ownerId } = request;
    if (!(await runAsOwner(ownerId, () => threads.get(threadId)))) {
      return 'notSent';
    }

    const tell = this.tellPhases(ownerId, threadId);
    for (let tries = 1; ; tries++) {
      try {
        if (!(await this.prepare(request, threadId, tell))) {
          return 'notSent';
        }

        return await answer({ ...request, isSentNow: true });
      } catch (error) {
        // A container lost between being ready and being sent the message never had it, so the next one is prepared.
        if (!isUndelivered(error) || tries === MAX_TRIES) {
          tell('failed');
          throw error;
        }
      }
    }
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
  private async prepare({ ownerId, senderId }: WindowCall, threadId: string, tell: (phase: Phase) => void): Promise<boolean> {
    const { hub, submissions } = this.parts;
    const submissionId = await submissions.begin(ownerId, threadId);
    if (!submissionId) {
      return false;
    }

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

    if (channel === 'agent:stop') {
      await gate.stop(ownerId, threadId);
    }

    return parts.answer(request);
  };
}
