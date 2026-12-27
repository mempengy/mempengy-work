// Keeps the model's reasoning only where what it was written after is still sent unchanged.
import { createHash } from 'node:crypto';
import { AIMessage, createMiddleware } from 'langchain';
import type { BaseMessage } from '@langchain/core/messages';

/**
 * The history a model is sent is not always the one it saw before: old results are cleared, a summary replaces the start, old screenshots
 * and repeated reads are shortened, and the tools and the system prompt can change. A model's reasoning was written after what it saw then,
 * and some APIs check that: Claude refuses a request whose reasoning follows history that has changed since. Other APIs do not check,
 * but reasoning written about text the model no longer has is of little use to it anyway.
 *
 * So every reply is stamped with a fingerprint of what came before it when it was written: the system prompt, the tools, and the messages,
 * with reasoning left out. Before each call the history about to be sent is fingerprinted the same way, and a reply whose stamp no longer
 * matches is sent without its reasoning. The saved chat keeps everything.
 *
 * Those are the replies written after the changed message and before the change. Replies before the changed message keep their reasoning,
 * so the prompt cache still holds up to the change. Replies written after the change keep theirs too: when they were written, the stale ones
 * were already sent without reasoning, and they are sent the same way from then on. Claude ties each reasoning to the one before it as
 * sent, so that stays valid.
 */

/** Where a reply keeps the fingerprint of what came before it. Read nowhere else, and not sent to any API. */
export const PRINT_KEY = 'priorContextPrint';

/** Content blocks that hold a model's reasoning, as the providers name them. */
const REASONING_TYPES = new Set(['thinking', 'redacted_thinking', 'reasoning']);
/** Where some providers put reasoning outside the content. */
const REASONING_FIELDS = ['reasoning_content', 'reasoning'];

type Part = { type?: string } & Record<string, unknown>;
type Tool = { name?: string; description?: string };

/** Orders text by code point, the same everywhere, unlike `localeCompare`. */
function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

const isReasoning = (part: unknown) => REASONING_TYPES.has((part as Part | null)?.type ?? '');

function hasReasoning(message: BaseMessage): boolean {
  if (Array.isArray(message.content) && message.content.some(isReasoning)) {
    return true;
  }

  return REASONING_FIELDS.some((field) => message.additional_kwargs?.[field] !== undefined);
}

/** JSON with keys in a fixed order, so the same message reads the same however it was built. Cache markers are left out: moving them changes nothing the model reads. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([key, item]) => key !== 'cache_control' && item !== undefined)
      .sort(([left], [right]) => compareText(left, right));

    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`;
  }

  return JSON.stringify(value) ?? 'null';
}

/** What the model reads of a message, without reasoning. */
function readableOf(message: BaseMessage): string {
  const content = Array.isArray(message.content) ? message.content.filter((part) => !isReasoning(part)) : message.content;
  const toolMessage = message as { tool_call_id?: string; status?: string };
  const calls = AIMessage.isInstance(message) ? (message.tool_calls ?? []).map((call) => ({ id: call.id, name: call.name, args: call.args })) : undefined;

  return stableJson({ type: message._getType(), name: message.name, content, calls, callId: toolMessage.tool_call_id, status: toolMessage.status });
}

const digest = (previous: string, text: string) => createHash('sha256').update(previous).update('\u0000').update(text).digest('hex');

/** The fingerprint of the system prompt and the tools, where every history starts. Tools are taken as a set, in name order. */
function startPrint(system: string, tools: readonly unknown[]): string {
  const described = tools
    .map((tool) => ({ name: (tool as Tool).name ?? '', description: (tool as Tool).description ?? '' }))
    .sort((left, right) => compareText(left.name, right.name));

  return digest('', stableJson({ system, tools: described }));
}

/** The same reply, without its reasoning. */
function withoutReasoning(message: AIMessage): AIMessage {
  const content = Array.isArray(message.content) ? message.content.filter((part) => !isReasoning(part)) : message.content;
  const hasCalls = (message.tool_calls?.length ?? 0) > 0;
  // A reply that was only reasoning would be left empty, which APIs refuse. It is kept as it is; such replies do not happen in practice.
  if (Array.isArray(content) && content.length === 0 && !hasCalls) {
    return message;
  }

  const additional = Object.fromEntries(Object.entries(message.additional_kwargs ?? {}).filter(([key]) => !REASONING_FIELDS.includes(key)));

  return new AIMessage({
    content: content as AIMessage['content'],
    additional_kwargs: additional,
    response_metadata: message.response_metadata,
    tool_calls: message.tool_calls,
    invalid_tool_calls: message.invalid_tool_calls,
    usage_metadata: message.usage_metadata,
    ...(message.name ? { name: message.name } : {}),
    ...(message.id ? { id: message.id } : {})
  });
}

export interface Sendable<TMessage extends BaseMessage> {
  /** The history to send: replies up to the last one whose prior context changed are without their reasoning. */
  messages: TMessage[];
  /** The fingerprint of everything sent, to stamp on the reply. */
  print: string;
}

/**
 * The history to send, with reasoning left out where it no longer follows what it was written after, and the fingerprint to stamp on the
 * reply. A reply with reasoning and no stamp (one saved before stamps existed) counts as changed: there is no telling what it saw.
 */
export function dropStaleReasoning<TMessage extends BaseMessage>(system: string, tools: readonly unknown[], messages: TMessage[]): Sendable<TMessage> {
  let print = startPrint(system, tools);
  let isChanged = false;
  const sent = messages.map((message) => {
    const isStale = AIMessage.isInstance(message) && hasReasoning(message) && message.response_metadata?.[PRINT_KEY] !== print;
    print = digest(print, readableOf(message));
    if (!isStale) {
      return message;
    }

    isChanged = true;

    return withoutReasoning(message as unknown as AIMessage) as unknown as TMessage;
  });

  return { messages: isChanged ? sent : messages, print };
}

/** Stamps a reply with the fingerprint of what it was written after. Anything else the model call returns is passed on as it is. */
function stamp(response: unknown, print: string): unknown {
  if (AIMessage.isInstance(response)) {
    response.response_metadata = { ...response.response_metadata, [PRINT_KEY]: print };
  }

  return response;
}

/**
 * See the top of this file. It goes last among the middleware that change what is sent, so it fingerprints exactly what the model reads.
 */
export function staleReasoning() {
  return createMiddleware({
    name: 'staleReasoning',
    wrapModelCall: async (request, handler) => {
      const system = request.systemMessage?.text ?? '';
      const { messages, print } = dropStaleReasoning(system, request.tools ?? [], request.messages);
      const response = await handler(messages === request.messages ? request : { ...request, messages });

      return stamp(response, print) as typeof response;
    }
  });
}
