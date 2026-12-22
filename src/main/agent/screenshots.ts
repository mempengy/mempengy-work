import { createMiddleware, ToolMessage } from 'langchain';
import { textOf } from './messages';

/**
 * Keeps only the newest screenshots in what is sent to the model. Clearing old results measures their text alone, so a screenshot
 * with a short caption would otherwise stay for the whole chat. Nothing is removed from the saved chat.
 */
export const KEEP_SCREENSHOTS = 3;
/** The cut-off moves this many at a time, so the history stays the same for several calls and the prompt cache survives. */
const STEP = 3;

type Message = { content?: unknown; name?: string; status?: string; tool_call_id?: string; id?: string; _getType?: () => string };

const isImage = (p: unknown) => ['image_url', 'image'].includes((p as { type?: string })?.type ?? '');
const isScreenshot = (m: Message) => m._getType?.() === 'tool' && !!m.name?.startsWith('computer_') && Array.isArray(m.content) && m.content.some(isImage);

/** The same array when there is nothing to drop. */
export function dropOldScreenshots<M extends Message>(messages: M[]): M[] {
  const shots = messages.flatMap((m, i) => (isScreenshot(m) ? [i] : []));
  const cut = Math.floor((shots.length - KEEP_SCREENSHOTS) / STEP) * STEP;
  if (cut <= 0) {
    return messages;
  }

  const out = messages.slice();
  for (const i of shots.slice(0, cut)) {
    const m = out[i];
    out[i] = new ToolMessage({
      content: `${textOf(m.content)}\n[An older screenshot was removed. Look again if you need one.]`,
      tool_call_id: m.tool_call_id ?? '',
      name: m.name,
      status: m.status === 'error' ? 'error' : 'success',
      ...(m.id ? { id: m.id } : {})
    }) as unknown as M;
  }

  return out;
}

export function pruneScreenshots() {
  return createMiddleware({
    name: 'pruneScreenshots',
    wrapModelCall: (request, handler) => {
      const messages = dropOldScreenshots(request.messages);

      return handler(messages === request.messages ? request : { ...request, messages });
    }
  });
}
