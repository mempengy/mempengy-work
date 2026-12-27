import { textOf } from './messages';

export const SUMMARY_TAG = 'pengy-summary';

/** Strip internal manual-compaction check-in turns from the serialized conversation sent to the summarizer. */
export function stripCompactNotes(prompt: string): string {
  return prompt.replace(/(?:^|\n)Human: \[Mempengy\] [^\n]*(?:\nAI: [^\n]*)?(?=\n|$)/g, '');
}

/** The summary itself, without the library's "you are in the middle of a conversation" wrapper. */
export function summaryText(msg: unknown): string | undefined {
  const text = textOf((msg as { content?: unknown } | null | undefined)?.content);
  const match = /<summary>\s*([\s\S]*?)\s*<\/summary>/.exec(text);

  return (match ? match[1] : text).trim() || undefined;
}

/**
 * The summarizer calls the model with a "nostream" tag, so nothing it writes is visible while it works. This wraps a model so
 * that call streams instead, tagged so the service can show the summary as it is written.
 */
/** The two calls of a chat model that the wrapper uses. Methods, so that a model's narrower input types still fit. */
interface StreamingModel {
  invoke(input: unknown, opts?: { tags?: string[] }): Promise<unknown>;
  stream(input: unknown, opts?: { tags?: string[] }): Promise<AsyncIterable<unknown>>;
}

export function streamSummaries<TModel extends StreamingModel>(model: TModel): TModel {
  const wrapped = Object.create(model) as TModel;
  wrapped.invoke = async (input: unknown, opts?: { tags?: string[] }) => {
    if (!opts?.tags?.includes('nostream')) {
      return model.invoke(input, opts);
    }

    const tags = [...opts.tags.filter((tag) => tag !== 'nostream'), SUMMARY_TAG];
    const clean = Array.isArray(input)
      ? input.map((message: unknown) =>
          message && typeof message === 'object' && 'content' in message && typeof message.content === 'string' && message.content.includes('[Mempengy]')
            ? Object.assign(Object.create(Object.getPrototypeOf(message)), message, { content: stripCompactNotes(message.content) })
            : message
        )
      : input;
    let acc: { concat(chunk: unknown): unknown } | undefined;
    for await (const chunk of await model.stream(clean, { ...opts, tags })) {
      acc = (acc ? acc.concat(chunk) : chunk) as typeof acc;
    }

    return acc;
  };

  return wrapped;
}
