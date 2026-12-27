// Which rows of a transcript need drawing again after a change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSameRow, prepareRows } from '../../src/renderer/src/components/chat/block-rows';
import type { AgentEvent } from '../../src/shared/events';
import { foldItem, type SessionItem } from '../../src/shared/session';
import { emptyState, type TState } from '../../src/shared/transcript';

const said = (text: string): SessionItem => ({ kind: 'user', text });
const happened = (event: AgentEvent): SessionItem => ({ kind: 'event', event });
const wrote = (text: string) => happened({ type: 'token', ns: [], text });
const fold = (items: SessionItem[], state: TState = emptyState()) => items.reduce((current, item) => foldItem(current, item, 0), state);

test('a token changes only the row being written', () => {
  const before = fold([
    said('Hello'),
    happened({ type: 'run_start', threadId: 't' }),
    wrote('First.'),
    happened({ type: 'run_end', threadId: 't', reason: 'done' }),
    said('Again'),
    happened({ type: 'run_start', threadId: 't' }),
    wrote('Sec')
  ]);
  const after = fold([wrote('ond')], before);
  const rowsBefore = prepareRows(before.blocks, false).rows;
  const rowsAfter = prepareRows(after.blocks, false).rows;

  assert.equal(rowsBefore.length, rowsAfter.length);
  const changed = rowsAfter.filter((row, i) => !isSameRow(rowsBefore[i], row));
  assert.deepEqual(
    changed.map((row) => row.key),
    [rowsAfter[rowsAfter.length - 1].key]
  );
});

test('a row is not the same once its block is copied for a change', () => {
  const before = fold([said('Hello'), happened({ type: 'run_start', threadId: 't' }), wrote('Hi')]);
  const after = fold([happened({ type: 'run_end', threadId: 't', reason: 'done' })], before);
  const [, textBefore] = prepareRows(before.blocks, false).rows;
  const [, textAfter] = prepareRows(after.blocks, false).rows;

  assert.equal(isSameRow(textBefore, textAfter), false);
});
