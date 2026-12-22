import { createMiddleware, ToolMessage } from 'langchain';
import { textOf } from './messages';

/**
 * Keeps only the newest views of a window or web page (screenshot and elements) in what is sent to the model. Clearing old results measures
 * their text alone and leaves actions be, so these would otherwise stay for the whole chat. Nothing is removed from the saved chat.
 */
export const KEEP_SCREENSHOTS = 3;
/** The cut-off moves this many at a time, so the history stays the same for several calls and the prompt cache survives. */
const STEP = 3;

type Message = { content?: unknown; name?: string; status?: string; tool_call_id?: string; id?: string; _getType?: () => string };

const isImage = (part: unknown) => ['image_url', 'image'].includes((part as { type?: string })?.type ?? '');
/** From the first marker to the last, so nothing a window wrote can end the block early and leave the rest unmarked. */
const WINDOW_CONTENT = /<window-content[\s\S]*<\/window-content>/;
const PAGE_CONTENT = /<untrusted_page_content>[\s\S]*<\/untrusted_page_content>/;

interface Kind {
  isFrom: (name: string) => boolean;
  content: RegExp;
  note: string;
}

const KINDS: Kind[] = [
  {
    isFrom: (name) => name.startsWith('computer_') && name !== 'computer_list',
    content: WINDOW_CONTENT,
    note: '[An older view of the window was removed. Look again if you need one.]'
  },
  {
    isFrom: (name) => name.startsWith('browser_') && name !== 'browser_extract_text',
    content: PAGE_CONTENT,
    note: '[An older view of the page was removed. Take a snapshot or screenshot if you need one.]'
  }
];

const isView = (message: Message, kind: Kind) =>
  message._getType?.() === 'tool' &&
  kind.isFrom(message.name ?? '') &&
  ((Array.isArray(message.content) && message.content.some(isImage)) || kind.content.test(textOf(message.content)));

function dropOld<TMessage extends Message>(messages: TMessage[], kind: Kind): TMessage[] {
  const views = messages.flatMap((message, i) => (isView(message, kind) ? [i] : []));
  const cut = Math.floor((views.length - KEEP_SCREENSHOTS) / STEP) * STEP;
  if (cut <= 0) {
    return messages;
  }

  const out = messages.slice();
  for (const i of views.slice(0, cut)) {
    const message = out[i];
    out[i] = new ToolMessage({
      content: `${textOf(message.content).replace(kind.content, '')}\n${kind.note}`,
      tool_call_id: message.tool_call_id ?? '',
      name: message.name,
      status: message.status === 'error' ? 'error' : 'success',
      ...(message.id ? { id: message.id } : {})
    }) as unknown as TMessage;
  }

  return out;
}

/** The same array when there is nothing to drop. */
export const dropOldScreenshots = <TMessage extends Message>(messages: TMessage[]): TMessage[] => KINDS.reduce(dropOld<TMessage>, messages);

export function pruneScreenshots() {
  return createMiddleware({
    name: 'pruneScreenshots',
    wrapModelCall: (request, handler) => {
      const messages = dropOldScreenshots(request.messages);

      return handler(messages === request.messages ? request : { ...request, messages });
    }
  });
}
