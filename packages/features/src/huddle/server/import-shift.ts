// Writes into the huddle rows of an export where the app's own documents and comments went when it was imported. The app's rows
// took later numbers here, and only the import knows which: the data half is given rows that already say so.
import type { ImportShift } from '@mempengy/feature-api/main';

type Row = Record<string, unknown>;

const isRow = (row: unknown): row is Row => typeof row === 'object' && row !== null;
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const numberOr = (value: unknown, orElse: (id: number) => number) => (typeof value === 'number' && value > 0 ? orElse(value) : value);

/** The exported value with the shift applied to the rows that point at the app's own. Whatever is not as expected is left as it is. */
export function shiftExported(exported: unknown, shift: ImportShift): unknown {
  if (!isRow(exported)) {
    return exported;
  }

  const moved = (name: string, change: (row: Row) => Row) => {
    const rows = exported[name];

    return Array.isArray(rows) ? rows.map((row) => (isRow(row) ? change(row) : row)) : rows;
  };

  return {
    ...exported,
    messages: moved('messages', (row) => ({
      ...row,
      artifact_id: numberOr(row.artifact_id, shift.artifact),
      comment_id: numberOr(row.comment_id, shift.comment),
      quote: shift.links(text(row.quote)),
      body: shift.links(text(row.body))
    })),
    questions: moved('questions', (row) => ({ ...row, question: shift.links(text(row.question)), answer: shift.links(text(row.answer)) }))
  };
}
