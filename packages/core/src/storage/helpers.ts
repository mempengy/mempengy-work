import type { InsertQueryBuilder, InsertResult, Kysely } from 'kysely';
import { HIT_END, HIT_START } from '@mempengy/shared/search';

/** Retrieve the generated key on the same connection as the insert. */
export async function insertReturningId<DB, Table extends keyof DB>(db: Kysely<DB>, query: InsertQueryBuilder<DB, Table, InsertResult>): Promise<number> {
  if (db.getExecutor().adapter.supportsReturning) {
    const row = await query.returning('id' as never).executeTakeFirstOrThrow();

    return Number((row as { id: number }).id);
  }

  const result = await query.executeTakeFirstOrThrow();
  if (result.insertId === undefined) {
    throw new Error('Database did not return the generated ID.');
  }

  return Number(result.insertId);
}

/** Splits a user search query into normalized lowercase alphanumeric/Unicode words (accent-folded). */
export function searchWords(query: string): string[] {
  return (
    query
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/** Accent-insensitive excerpt highlighting for search results across all RDBMS providers. */
export function buildSearchSnippet(text: string, query: string): string {
  const words = searchWords(query);
  if (!words.length || !text) {
    return '';
  }

  // Fold diacritics while preserving 1-to-1 character indices for excerpt slicing.
  const chars = [...text];
  const foldedChars: string[] = [];
  const originalOffsets: number[] = [];
  let offset = 0;
  for (const character of chars) {
    const base = character.normalize('NFD').replace(/\p{M}/gu, '');
    for (const part of base) {
      foldedChars.push(part);
      originalOffsets.push(offset);
    }

    offset += character.length;
  }

  const folded = foldedChars.join('');
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join('|')})[\\p{L}\\p{N}]*`, 'giu');
  const firstMatch = pattern.exec(folded);
  if (!firstMatch) {
    return '';
  }

  const startFolded = Math.max(0, firstMatch.index - 60);
  const endFolded = Math.min(folded.length, firstMatch.index + 120);
  const startOrig = originalOffsets[startFolded] ?? 0;
  const endOrig = endFolded < originalOffsets.length ? originalOffsets[endFolded] : text.length;

  pattern.lastIndex = 0;
  const sliceFolded = folded.slice(startFolded, endFolded);
  let out = '';
  let cursor = startOrig;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(sliceFolded)) !== null) {
    const matchStart = originalOffsets[startFolded + match.index] ?? cursor;
    const matchEndFolded = startFolded + match.index + match[0].length;
    const matchEnd = matchEndFolded < originalOffsets.length ? originalOffsets[matchEndFolded] : endOrig;
    out += text.slice(cursor, matchStart);
    out += HIT_START + text.slice(matchStart, matchEnd) + HIT_END;
    cursor = matchEnd;
  }

  out += text.slice(cursor, endOrig);

  return (startOrig > 0 ? '…' : '') + out + (endOrig < text.length ? '…' : '');
}
