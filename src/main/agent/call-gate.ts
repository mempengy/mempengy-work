import { AIMessage } from '@langchain/core/messages';
import { createMiddleware } from 'langchain';

/**
 * Asks before every model call of a chat whether it may go ahead. A huddle uses it to hold its token budget: the check at the end of a
 * run comes too late for a run that goes on for many calls, or for several that go on at once. When the answer is no, the call is not
 * made and the step ends with a short note, so the run winds down; whoever said no has already paused the chat's work.
 */
export function callGate(refused: (threadId: string) => boolean) {
  return createMiddleware({
    name: 'callGate',
    wrapModelCall: (request, handler) => {
      const thread = String((request.runtime as { configurable?: { thread_id?: unknown } } | undefined)?.configurable?.thread_id ?? '');
      if (thread && refused(thread)) {
        return new AIMessage({ content: 'Paused: the Huddle session used its token budget.' }) as never;
      }

      return handler(request);
    }
  });
}
