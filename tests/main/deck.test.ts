import test from 'node:test';
import assert from 'node:assert/strict';
import { lintDeck } from '@mempengy/shared/features/office/common/engine/deck-lint';

test('lintDeck flags crowded, long and repeated slides', () => {
  const warnings = lintDeck([
    { layout: 'title', title: 'Deck' },
    { layout: 'bullets', title: 'A '.repeat(60), bullets: ['1', '2', '3', '4', '5', '6'] },
    { layout: 'bullets', title: 'A '.repeat(60), bullets: [Array(20).fill('word').join(' ')] },
    { layout: 'bullets', title: 'Four', bullets: ['x'] },
    { layout: 'table', title: 'T', rows: [['a', 'b'], ['c']] }
  ]);
  const all = warnings.join('\n');
  assert.match(all, /Slide 2.*wrap to 3/);
  assert.match(all, /Slide 2.*6 lines in bullets/);
  assert.match(all, /Slide 3.*over 18 words/);
  assert.match(all, /Slide 3.*same title as slide 2/);
  assert.match(all, /different numbers of cells/);
  assert.match(all, /three bullet slides in a row/);
  assert.match(all, /closing slide/);
});

test('lintDeck is quiet for a tidy deck', () => {
  assert.deepEqual(
    lintDeck([
      { layout: 'title', title: 'Hi' },
      { layout: 'bullets', title: 'Point', bullets: ['a', 'b'], notes: 'n' }
    ]),
    []
  );
});
