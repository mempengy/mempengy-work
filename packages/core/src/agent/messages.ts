import { ToolMessage } from '@langchain/core/messages';
/** Reading what a model sends back. Providers disagree on where things go, so these look in every place they use. */

/** The text in message content, which is a string or a list of parts. */
/** One block of a message's content, as far as we read it. Providers disagree on the rest. */
type ContentPart = { type?: string; text?: unknown; thinking?: unknown; reasoning?: unknown; summary?: unknown };

const textOfBlock = (part: ContentPart | null | undefined) => (part?.type === 'text' ? part.text : '');

export const textOf = (content: unknown): string => {
  if (typeof content === 'string') {
    return content;
  }

  return Array.isArray(content) ? content.map((part) => (typeof part === 'string' ? part : textOfBlock(part))).join('') : '';
};

/** The model's reasoning in a streamed chunk, from either place providers put it. */
export function reasoningOf(msg: unknown): string {
  const message = msg as { content?: unknown; additional_kwargs?: { reasoning_content?: unknown } } | null | undefined;
  const rc = message?.additional_kwargs?.reasoning_content;
  if (typeof rc === 'string' && rc) {
    return rc;
  }

  if (!Array.isArray(message?.content)) {
    return '';
  }

  return (message.content as (ContentPart | null | undefined)[])
    .map((part) => {
      if (part?.type === 'thinking' && typeof part.thinking === 'string') {
        return part.thinking;
      }

      if (part?.type === 'reasoning') {
        if (typeof part.reasoning === 'string') {
          return part.reasoning;
        }

        if (Array.isArray(part.summary)) {
          return part.summary.map((entry: { text?: unknown } | null) => (typeof entry?.text === 'string' ? entry.text : '')).join('');
        }
      }

      return '';
    })
    .join('');
}

export const messageKind = (message: unknown): string | undefined => {
  const typed = message as { getType?: () => string; _getType?: () => string } | null | undefined;

  return typed?.getType?.() ?? typed?._getType?.();
};

/** The tool messages of a tool call's result: the message itself, or those inside the `Command` that `task` returns. */
export function toolMessagesOf(result: unknown): ToolMessage[] {
  const messages = ToolMessage.isInstance(result) ? [result] : ((result as { update?: { messages?: unknown[] } } | undefined)?.update?.messages ?? []);

  return messages.filter((message): message is ToolMessage => ToolMessage.isInstance(message));
}
