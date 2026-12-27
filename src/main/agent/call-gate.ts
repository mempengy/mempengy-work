import { AIMessage } from '@langchain/core/messages';
import { createMiddleware } from 'langchain';

/**
 * Asks before every model call of a chat whether it may go ahead. When it may not, the call is not made and the step ends with the
 * reason, so the run winds down; whoever refused has already paused the chat's work.
 */
export function callGate(refusalFor: (threadId: string) => string | undefined) {
  return createMiddleware({
    name: 'callGate',
    wrapModelCall: (request, handler) => {
      const thread = String((request.runtime as { configurable?: { thread_id?: unknown } } | undefined)?.configurable?.thread_id ?? '');
      const refusal = thread ? refusalFor(thread) : undefined;
      if (refusal) {
        return new AIMessage({ content: refusal }) as never;
      }

      return handler(request);
    }
  });
}
