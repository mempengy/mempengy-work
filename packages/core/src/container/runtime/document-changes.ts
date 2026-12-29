// What one write of a feature's file changed, as changes the control plane can make on what it holds now.
import { isDeepStrictEqual } from 'node:util';
import { isRecord } from '@mempengy/shared/guards';
import type { DocumentChange, DocumentEntry } from '../protocol';

const isEntries = (value: unknown): value is DocumentEntry[] => Array.isArray(value) && value.every((item) => isRecord(item) && typeof item.id === 'number');

function entryChanges(key: string, before: DocumentEntry[], after: DocumentEntry[]): DocumentChange[] {
  const removed = before.filter((entry) => !after.some(({ id }) => id === entry.id));

  return [
    ...removed.map(({ id }): DocumentChange => ({ type: 'removeEntry', key, id })),
    ...after.flatMap((entry): DocumentChange[] => {
      const earlier = before.find(({ id }) => id === entry.id);
      if (!earlier) {
        return [{ type: 'addEntry', key, entry }];
      }

      return isDeepStrictEqual(earlier, entry) ? [] : [{ type: 'putEntry', key, entry }];
    })
  ];
}

function fieldsOf(text: string | undefined): Record<string, unknown> {
  const parsed = text ? (JSON.parse(text) as unknown) : {};

  return isRecord(parsed) ? parsed : {};
}

/** A file is a JSON object. A list in it whose entries have ids changes entry by entry, everything else field by field. */
export function changesBetween(before: string | undefined, after: string): DocumentChange[] {
  if (!after) {
    return [{ type: 'clear' }];
  }

  const earlier = fieldsOf(before);
  const later = fieldsOf(after);

  return [
    ...Object.keys(earlier)
      .filter((key) => !Object.hasOwn(later, key))
      .map((key): DocumentChange => ({ type: 'delete', key })),
    ...Object.entries(later).flatMap(([key, value]): DocumentChange[] => {
      const was = earlier[key];
      if (isDeepStrictEqual(was, value)) {
        return [];
      }

      return isEntries(value) && (was === undefined || isEntries(was)) ? entryChanges(key, was ?? [], value) : [{ type: 'set', key, value }];
    })
  ];
}
