// A change a container made to a feature's file, made here on the file as it is now. Applying one twice does nothing more.
import { isDeepStrictEqual } from 'node:util';
import { isRecord } from '@mempengy/shared/guards';
import type { DocumentChange, DocumentEntry } from '../protocol';

const sameButId = ({ id: _first, ...first }: DocumentEntry, { id: _second, ...second }: DocumentEntry) => isDeepStrictEqual(first, second);

function changeEntries(entries: DocumentEntry[], change: Extract<DocumentChange, { type: 'addEntry' | 'putEntry' | 'removeEntry' }>): DocumentEntry[] {
  if (change.type === 'removeEntry') {
    return entries.filter(({ id }) => id !== change.id);
  }

  const { entry } = change;
  if (change.type === 'putEntry') {
    // One removed here meanwhile stays removed.
    return entries.map((existing) => (existing.id === entry.id ? entry : existing));
  }

  if (entries.some((existing) => sameButId(existing, entry))) {
    return entries;
  }

  // Its number may have been taken since the container read the list.
  const isTaken = entries.some(({ id }) => id === entry.id);

  return [...entries, isTaken ? { ...entry, id: Math.max(...entries.map(({ id }) => id)) + 1 } : entry];
}

function applyChange(fields: Map<string, unknown>, change: DocumentChange): void {
  if (change.type === 'clear') {
    fields.clear();
  } else if (change.type === 'set') {
    fields.set(change.key, change.value);
  } else if (change.type === 'delete') {
    fields.delete(change.key);
  } else {
    const entries = fields.get(change.key);
    fields.set(change.key, changeEntries(Array.isArray(entries) ? (entries as DocumentEntry[]).filter(isRecord) : [], change));
  }
}

/** The file's text after the changes. A file with nothing left in it is empty. */
export function applyDocumentChanges(current: string | undefined, changes: DocumentChange[]): string {
  const parsed = current ? (JSON.parse(current) as unknown) : {};
  const fields = new Map(Object.entries(isRecord(parsed) ? parsed : {}));
  for (const change of changes) {
    applyChange(fields, change);
  }

  return changes.at(-1)?.type === 'clear' ? '' : JSON.stringify(Object.fromEntries(fields), null, 2);
}
