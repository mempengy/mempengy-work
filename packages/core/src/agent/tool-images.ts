import { createMiddleware, HumanMessage, ToolMessage } from 'langchain';

/**
 * Pictures that tools return (rendered slides), made fit for the model being called. It changes only the copy of the history that is
 * sent: a model that cannot see gets a note instead, and an API that refuses pictures in tool results gets them in a message just
 * after the results.
 */

type Part = { type?: string; text?: string };
type Message = { content?: unknown; name?: string; status?: string; tool_call_id?: string; id?: string; _getType?: () => string };

const isImage = (part: unknown) => ['image_url', 'image'].includes((part as Part)?.type ?? '');
const hasImage = (message: Message) => message._getType?.() === 'tool' && Array.isArray(message.content) && message.content.some(isImage);

export interface ImageSupport {
  vision: boolean;
  inToolResults: boolean;
}

/** The messages as the model can take them. Returns the same array when nothing needs to change. */
export function fitToolImages<TMessage extends Message>(messages: TMessage[], support: ImageSupport): TMessage[] {
  if ((support.vision && support.inToolResults) || !messages.some(hasImage)) {
    return messages;
  }

  const out: TMessage[] = [];
  let waiting: unknown[] = [];
  // Every result of one turn of calls has to follow it directly, so the pictures go after the last of them.
  const flush = () => {
    if (!waiting.length) {
      return;
    }

    out.push(
      new HumanMessage({
        content: [{ type: 'text', text: 'Pictures returned by the tool calls above (not a message from the user):' }, ...waiting] as never
      }) as unknown as TMessage
    );
    waiting = [];
  };

  for (const message of messages) {
    if (message._getType?.() !== 'tool') {
      flush();
    }

    if (!hasImage(message)) {
      out.push(message);
      continue;
    }

    const parts = message.content as unknown[];
    const text = parts
      .filter((part) => !isImage(part))
      .map((part) => (part as Part).text ?? '')
      .join('\n');
    const note = support.vision ? '[The picture follows these results.]' : '[A picture was here; this model cannot see pictures.]';
    out.push(
      new ToolMessage({
        content: `${text}\n${note}`,
        tool_call_id: message.tool_call_id ?? '',
        name: message.name,
        status: message.status === 'error' ? 'error' : 'success',
        ...(message.id ? { id: message.id } : {})
      }) as unknown as TMessage
    );
    if (support.vision) {
      waiting.push(...parts.filter(isImage));
    }
  }

  flush();

  return out;
}

/** How a model that turns out not to take pictures words its refusal. */
const REFUSED = /image|vision|multi-?modal|content.*(must be|should be) a? ?string/i;

export function toolImages(support: ImageSupport) {
  return createMiddleware({
    name: 'ToolImages',
    wrapModelCall: async (request, handler) => {
      const messages = fitToolImages(request.messages, support);
      try {
        return await handler(messages === request.messages ? request : { ...request, messages });
      } catch (e) {
        // Vision was guessed from the model's name: if it was wrong, carry on without the pictures.
        if (!support.vision || !request.messages.some(hasImage) || !REFUSED.test(e instanceof Error ? e.message : String(e))) {
          throw e;
        }

        return handler({ ...request, messages: fitToolImages(request.messages, { vision: false, inToolResults: false }) });
      }
    }
  });
}
