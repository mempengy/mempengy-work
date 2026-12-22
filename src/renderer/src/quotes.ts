import { signal } from '@preact/signals';

import type { Quote } from '../../shared/quotes';

export { splitQuotes, withQuotes } from '../../shared/quotes';
export type { Quote };

export const quotes = signal<Quote[]>([]);

const MAX = 2000;

export function addQuote(text: string, from?: string) {
  const quoted = text.trim().slice(0, MAX);
  if (!quoted || quotes.value.some((quote) => quote.text === quoted && quote.from === from)) {
    return;
  }

  quotes.value = [...quotes.value, { text: quoted, from }];
}

export const removeQuote = (i: number) => (quotes.value = quotes.value.filter((_, j) => j !== i));
export const clearQuotes = () => (quotes.value = []);
