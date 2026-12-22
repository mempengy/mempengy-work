import { textOf } from './messages';

export const SUMMARY_TAG = 'pengy-summary';

/** Strip internal manual-compaction check-in turns from the serialized conversation sent to the summarizer. */
export function stripCompactNotes(prompt: string): string {
  return prompt.replace(/(?:^|\n)Human: \[Mempengy\] [^\n]*(?:\nAI: [^\n]*)?(?=\n|$)/g, '');
}

/** The summary itself, without the library's "you are in the middle of a conversation" wrapper. */
export function summaryText(msg: any): string | undefined {
  const t = textOf(msg?.content);
  const m = /<summary>\s*([\s\S]*?)\s*<\/summary>/.exec(t);

  return (m ? m[1] : t).trim() || undefined;
}

/**
 * The summarizer calls the model with a "nostream" tag, so nothing it writes is visible while it works. This wraps a model so
 * that call streams instead, tagged so the service can show the summary as it is written.
 */
export function streamSummaries<M extends { invoke: (...a: any[]) => Promise<any>; stream: (...a: any[]) => Promise<AsyncIterable<any>> }>(model: M): M {
  const wrapped: any = Object.create(model);
  wrapped.invoke = async (input: unknown, opts?: { tags?: string[] }) => {
    if (!opts?.tags?.includes('nostream')) {
      return model.invoke(input, opts);
    }

    const tags = [...opts.tags.filter((t) => t !== 'nostream'), SUMMARY_TAG];
    const clean = Array.isArray(input)
      ? input.map((m: unknown) =>
          m && typeof m === 'object' && 'content' in m && typeof m.content === 'string' && m.content.includes('[Mempengy]')
            ? Object.assign(Object.create(Object.getPrototypeOf(m)), m, { content: stripCompactNotes(m.content) })
            : m
        )
      : input;
    let acc: any;
    for await (const c of await model.stream(clean, { ...opts, tags })) {
      acc = acc ? acc.concat(c) : c;
    }

    return acc;
  };

  return wrapped;
}
