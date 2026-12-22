/** Markers around matched words in a search snippet (control characters never occur in chat text). */
export const HIT_START = '\u0001';
export const HIT_END = '\u0002';

/** A snippet as plain and highlighted pieces, in order. */
export function splitSnippet(snippet: string): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = [];
  for (const [i, part] of snippet.split(HIT_START).entries()) {
    const [hit, rest] = i === 0 ? [undefined, part] : part.split(HIT_END);
    if (hit) {
      out.push({ text: hit, hit: true });
    }

    if (rest) {
      out.push({ text: rest, hit: false });
    }
  }

  return out;
}

/** Does every word of the query start a word in the text? Case and accents ignored. */
export function matchesWords(text: string, query: string): boolean {
  const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const words = norm(text).match(/[\p{L}\p{N}]+/gu) ?? [];
  const q = norm(query).match(/[\p{L}\p{N}]+/gu) ?? [];

  return q.length > 0 && q.every((w) => words.some((x) => x.startsWith(w)));
}
