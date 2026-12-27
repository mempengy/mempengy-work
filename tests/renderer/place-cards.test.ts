import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeCards } from '../../src/renderer/src/components/comments/place-cards';

const cards = [
  { anchor: 100, height: 50 },
  { anchor: 120, height: 50 },
  { anchor: 130, height: 50 },
  { anchor: 500, height: 50 }
];

test('a card is level with its passage, or pushed down past the one above', () => {
  assert.deepEqual(placeCards(cards, -1), [100, 158, 216, 500]);
});

test('the selected card is level with its passage, and those above move up', () => {
  const lower = cards.map((card) => ({ ...card, anchor: card.anchor + 100 }));
  assert.deepEqual(placeCards(lower, 2), [114, 172, 230, 600]);
});

test('no card touches the top of the document', () => {
  const crowded = [
    { anchor: 10, height: 50 },
    { anchor: 20, height: 50 }
  ];
  assert.deepEqual(placeCards(crowded, 1), [16, 74]);
});

test('no cards, no places', () => {
  assert.deepEqual(placeCards([], -1), []);
});
