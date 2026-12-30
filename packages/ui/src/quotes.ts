import { effect, signal } from '@preact/signals-react';
import { keepPerPane, keyedForPane, keyedOfPane, openPanes } from './state/pane-workspace';

import type { Quote } from '@mempengy/shared/quotes';

export { splitQuotes, withQuotes } from '@mempengy/shared/quotes';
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

const isQuoteList = (value: unknown): Quote[] | null =>
  Array.isArray(value) && value.every((quote) => typeof quote?.text === 'string') ? (value as Quote[]) : null;

keepPerPane('quotes', {
  read: (paneId) => keyedOfPane(quotesByKey.peek(), paneId, (quotes) => quotes),
  write: (paneId, saved) => void (quotesByKey.value = { ...quotesByKey.peek(), ...keyedForPane(saved, paneId, isQuoteList) })
});

// A closed pane's quotes go with it.
effect(() => {
  const open = new Set(openPanes.value.map((pane) => pane.paneId));
  const quotes = quotesByKey.peek();
  const kept = Object.entries(quotes).filter(([key]) => !open.size || open.has(key.slice(0, key.indexOf(' '))));
  if (kept.length !== Object.keys(quotes).length) {
    quotesByKey.value = Object.fromEntries(kept);
  }
});
