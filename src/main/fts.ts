/**
 * What was typed, as an FTS5 query: every word must be there, and the last one matches by prefix so results follow the typing.
 * Null when there is no word to look for.
 */
export function toMatch(query: string): string | null {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

  return words.length ? words.map((word, i) => `"${word}"${i === words.length - 1 ? '*' : ''}`).join(' ') : null;
}
