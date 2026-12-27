import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePlaceId, encodePlaceId } from '../../src/shared/place-id';

test('remote IDs carry their place and cannot collide across hosts', () => {
  const first = encodePlaceId({ placeId: 'one', id: 'same:id/with spaces' });
  const second = encodePlaceId({ placeId: 'two', id: 'same:id/with spaces' });
  assert.notEqual(first, second);
  assert.deepEqual(decodePlaceId(first), { placeId: 'one', id: 'same:id/with spaces' });
  for (const invalid of ['local-id', 'pengy-place::id', 'pengy-place:one:', 'pengy-place:one:%GG', 'pengy-place:one:id:extra']) {
    assert.equal(decodePlaceId(invalid), null);
  }
});
