/** Reading what a model sends back. Providers disagree on where things go, so these look in every place they use. */

/** The text in message content, which is a string or a list of parts. */
export const textOf = (c: unknown): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p?.type === 'text' ? p.text : '')).join('') : '';

/** The model's reasoning in a streamed chunk, from either place providers put it. */
export function reasoningOf(msg: any): string {
  const rc = msg?.additional_kwargs?.reasoning_content;
  if (typeof rc === 'string' && rc) {
    return rc;
  }

  if (!Array.isArray(msg?.content)) {
    return '';
  }

  return msg.content
    .map((p: any) => {
      if (p?.type === 'thinking' && typeof p.thinking === 'string') {
        return p.thinking;
      }

      if (p?.type === 'reasoning') {
        if (typeof p.reasoning === 'string') {
          return p.reasoning;
        }

        if (Array.isArray(p.summary)) {
          return p.summary.map((s: any) => (typeof s?.text === 'string' ? s.text : '')).join('');
        }
      }

      return '';
    })
    .join('');
}

export const messageKind = (m: any): string | undefined => m?.getType?.() ?? m?._getType?.();
