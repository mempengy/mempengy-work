import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineDelta } from '../../src/shared/line-diff';

test('counts added and removed lines like git does', () => {
  assert.deepEqual(lineDelta('', 'a\nb\n'), { added: 2, removed: 0 });
  assert.deepEqual(lineDelta('a\nb\n', ''), { added: 0, removed: 2 });
  assert.deepEqual(lineDelta('a\nb\nc\n', 'a\nB\nc\n'), { added: 1, removed: 1 });
  assert.deepEqual(lineDelta('a\nb\nc\n', 'a\nb\nc\n'), { added: 0, removed: 0 });
  assert.deepEqual(lineDelta('a\nb\nc\nd\n', 'b\nc\nd\ne\n'), { added: 1, removed: 1 });
  assert.deepEqual(lineDelta('x', 'x\n'), { added: 0, removed: 0 }, 'a final newline alone is not a change');
});

test('a moved block counts once on each side, and a huge change still gives an answer', () => {
  assert.deepEqual(lineDelta('1\n2\n3\n4\n5\n', '4\n5\n1\n2\n3\n'), { added: 2, removed: 2 });
  const big = Array.from({ length: 4000 }, (_, i) => `line ${i}`);
  const edited = big.map((line, i) => (i % 2 ? line : `${line} changed`));
  const delta = lineDelta(big.join('\n'), edited.join('\n'));
  assert.deepEqual(delta, { added: 2000, removed: 2000 });
});
