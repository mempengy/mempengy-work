import type { ChatDelta } from '@mempengy/shared/session';
import type { ThreadData } from '../../data/types';
import { runAsOwner } from '../../ownership';
import { PREPARE_CHAT_CHANNEL } from '../protocol';
import type { ContainerHub, WindowCall } from './hub';
import type { ContainerHubParts } from './hub-parts';

/** Keep the draft in the window until the container and project are ready. The actual submission still goes through
 * the usual message queue. A stop during preparation can cancel even a call waiting for the first connection. */
export function prepareSubmissions(
  answer: (request: WindowCall) => Promise<unknown>,
  hub: Pick<ContainerHub, 'call' | 'isLive'>,
  threads: Pick<ThreadData, 'get'>,
  send: ContainerHubParts['sendToWindows']
) {
  const preparing = new Map<string, AbortController>();

  return async (request: WindowCall) => {
    const {
      ownerId,
      channel,
      args: [threadId]
    } = request;
    if (typeof threadId !== 'string' || (channel !== 'chat:submit' && channel !== 'agent:stop')) {
      return answer(request);
    }

    const key = JSON.stringify([ownerId, threadId]);
    if (channel === 'agent:stop') {
      preparing.get(key)?.abort();

      return answer(request);
    }

    if (preparing.has(key)) {
      return 'notSent';
    }

    const controller = new AbortController();
    preparing.set(key, controller);
    const tell = (phase: 'session' | 'ready' | 'failed') => {
      const at = Date.now();
      const delta: ChatDelta = { threadId, at, seq: 0, transient: true, item: { kind: 'event', event: { type: 'workspace_status', phase, at } } };
      send(ownerId, null, 'chat:delta', delta);
    };

    try {
      const thread = await runAsOwner(ownerId, () => threads.get(threadId));
      if (!thread || controller.signal.aborted) {
        return 'notSent';
      }

      if (!(await hub.isLive(ownerId))) {
        tell('session');
      }

      await hub.call({ ownerId, senderId: request.senderId, channel: PREPARE_CHAT_CHANNEL, args: [threadId], signal: controller.signal });
      if (controller.signal.aborted) {
        tell('ready');

        return 'notSent';
      }

      tell('ready');
    } catch (error) {
      if (controller.signal.aborted) {
        tell('ready');

        return 'notSent';
      }

      tell('failed');
      throw error;
    } finally {
      preparing.delete(key);
    }

    return answer(request);
  };
}
