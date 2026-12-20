import { textOf } from './messages'

export const SUMMARY_TAG = 'pengy-summary'

/** The summary itself, without the library's "you are in the middle of a conversation" wrapper. */
export function summaryText(msg: any): string | undefined {
  const t = textOf(msg?.content)
  const m = /<summary>\s*([\s\S]*?)\s*<\/summary>/.exec(t)
  return (m ? m[1] : t).trim() || undefined
}

/**
 * The summarizer calls the model with a "nostream" tag, so nothing it writes is visible while it works. This wraps a model so
 * that call streams instead, tagged so the service can show the summary as it is written.
 */
export function streamSummaries<M extends { invoke: (...a: any[]) => Promise<any>; stream: (...a: any[]) => Promise<AsyncIterable<any>> }>(model: M): M {
  const wrapped: any = Object.create(model)
  wrapped.invoke = async (input: unknown, opts?: { tags?: string[] }) => {
    if (!opts?.tags?.includes('nostream')) return model.invoke(input, opts)
    const tags = [...opts.tags.filter((t) => t !== 'nostream'), SUMMARY_TAG]
    let acc: any
    for await (const c of await model.stream(input, { ...opts, tags })) acc = acc ? acc.concat(c) : c
    return acc
  }
  return wrapped
}

