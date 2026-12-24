import { signal } from '@preact/signals';

import type { Quote } from '../../shared/quotes';

export { splitQuotes, withQuotes } from '../../shared/quotes';
export type { Quote };

const quotesByKey = signal<Record<string, Quote[]>>({});

const MAX = 2000;

/** The passages quoted into one composer. `key` is as for attachments (`useComposerKey`). */
export const quotesOf = (key: string): Quote[] => quotesByKey.value[key] ?? [];

export const setQuotes = (key: string, next: Quote[]) => void (quotesByKey.value = { ...quotesByKey.peek(), [key]: next });

export function addQuote(key: string, text: string, from?: string) {
  const quoted = text.trim().slice(0, MAX);
  const current = quotesByKey.peek()[key] ?? [];
  if (!quoted || current.some((quote) => quote.text === quoted && quote.from === from)) {
    return;
  }

  setQuotes(key, [...current, { text: quoted, from }]);
}

export const removeQuote = (key: string, i: number) =>
  setQuotes(
    key,
    quotesOf(key).filter((_, j) => j !== i)
  );

export const clearQuotes = (key: string) => setQuotes(key, []);
