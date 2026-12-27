import { AIMessage, createMiddleware, ToolMessage } from 'langchain';
import type { BaseMessage } from '@langchain/core/messages';

/**
 * Makes the history a model is sent satisfy what its API requires: every tool call of an assistant message is answered by a tool
 * message, and the answers come directly after it, in the order of the calls. The framework's own repair only checks that an answer
 * exists somewhere later, so a message that landed between a call and its answer got through, and the API refused the request
 * ("assistant message with tool_calls must be followed by tool messages"). A refused request stays refused: the same history is sent
 * again on every retry.
 *
 * What it does, on the copy that is sent (the saved history is not changed):
 * - an answer found later is moved up to sit directly after its call, and whatever it passed follows the group;
 * - a call with no answer gets one that says so, as the framework's repair does;
 * - an answer with no call before it is left out.
 */
const NO_RESULT = (name: string, id: string) =>
  `Tool call ${name} with id ${id} did not complete: no result was recorded. It may have been cancelled or interrupted.`;

const callsOf = (message: BaseMessage) => (AIMessage.isInstance(message) ? (message.tool_calls ?? []).filter((call) => !!call.id) : []);

/** The messages in an order every API accepts. Returns the same array when it already is. */
export function orderToolResults<TMessage extends BaseMessage>(messages: TMessage[]): TMessage[] {
  const answers = new Map<string, number>();
  messages.forEach((message, i) => {
    if (ToolMessage.isInstance(message) && !answers.has(message.tool_call_id)) {
      answers.set(message.tool_call_id, i);
    }
  });
  const placed = new Set<number>();
  const ordered: TMessage[] = [];
  messages.forEach((message, i) => {
    // An answer is placed by its call, which comes first. One no call placed was asked for by nothing.
    if (placed.has(i) || ToolMessage.isInstance(message)) {
      return;
    }

    ordered.push(message);
    for (const call of callsOf(message)) {
      const answerAt = answers.get(call.id as string);
      if (answerAt !== undefined && answerAt > i && !placed.has(answerAt)) {
        placed.add(answerAt);
        ordered.push(messages[answerAt]);
        continue;
      }

      ordered.push(
        new ToolMessage({
          content: NO_RESULT(call.name, call.id as string),
          name: call.name,
          tool_call_id: call.id as string,
          status: 'error'
        }) as unknown as TMessage
      );
    }
  });
  const isUnchanged = ordered.length === messages.length && ordered.every((message, i) => message === messages[i]);

  return isUnchanged ? messages : ordered;
}

/** Sends the model its history in an order its API accepts. See `orderToolResults`. */
export function toolResultOrder() {
  return createMiddleware({
    name: 'toolResultOrder',
    wrapModelCall: (request, handler) => {
      const messages = orderToolResults(request.messages);

      return handler(messages === request.messages ? request : { ...request, messages });
    }
  });
}
