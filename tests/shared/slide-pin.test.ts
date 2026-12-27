import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followPin, ninthOf, pinAt, pinOnShape, type DeckPage, type SlideShapeBox } from '@mempengy/shared/features/office/common/slide-pin';

const bullets: SlideShapeBox = {
  id: 3,
  ref: 'slide:0:256:shape:3',
  name: 'Text 2',
  x: 0.1,
  y: 0.3,
  width: 0.8,
  height: 0.5,
  paragraphs: [
    { text: 'Prices rose in every region', x: 0.1, y: 0.3, width: 0.5, height: 0.08 },
    { text: 'Churn stayed flat', x: 0.1, y: 0.5, width: 0.3, height: 0.08 }
  ]
};

const page = (key: number, number: number, shapes: SlideShapeBox[]): DeckPage => ({ key, number, shapes: () => shapes });

const churnPin = () => pinAt(page(256, 1, [bullets]), { x: 0.2, y: 0.54 });

test('a pin holds the topmost shape and the paragraph under it', () => {
  const cover = { ...bullets, id: 9, name: 'Cover', paragraphs: [] };

  assert.equal(churnPin().shape?.text, 'Churn stayed flat');
  assert.equal(pinAt(page(256, 1, [bullets, cover]), { x: 0.2, y: 0.54 }).shape?.name, 'Cover');
});

test('a pin on empty space has no shape, and a comment on the whole slide has no point', () => {
  assert.deepEqual(pinAt(page(256, 1, [bullets]), { x: 0.95, y: 0.95 }), { slide: 256, at: { x: 0.95, y: 0.95 } });
  assert.deepEqual(pinAt(page(256, 1, [bullets])), { slide: 256 });
});

test('the puck follows its shape to another slide number and another place', () => {
  const moved = { ...bullets, x: 0.2 };
  const { pin, number } = followPin(churnPin(), [page(300, 1, []), page(256, 2, [moved])]);

  assert.equal(number, 2);
  assert.ok(Math.abs(pin.at!.x - 0.3) < 1e-9);
});

test('a redone slide is matched by the words, and a deleted shape keeps the last spot', () => {
  const redone = { ...bullets, id: 7, name: 'Body', y: 0.4, paragraphs: [{ ...bullets.paragraphs[1], y: 0.7 }] };
  assert.equal(followPin(churnPin(), [page(256, 1, [redone])]).pin.shape?.id, 7);

  const gone = followPin(churnPin(), [page(256, 1, [])]).pin;
  assert.equal(gone.lost, 'shape');
  assert.deepEqual(gone.at, churnPin().at);
  assert.equal(followPin(gone, [page(256, 1, [bullets])]).pin.lost, undefined);
});

test('a deleted slide is reported as lost', () => {
  assert.equal(followPin(churnPin(), [page(300, 1, [])]).pin.lost, 'slide');
});

test('an agent can pin a shape by naming words in it', () => {
  const pin = pinOnShape(page(256, 1, [bullets]), bullets.ref, 'churn');

  assert.equal(pin?.shape?.text, 'Churn stayed flat');
  assert.equal(pinOnShape(page(256, 1, [bullets]), 'slide:0:256:shape:99'), null);
});

test('a point is named by the ninth it is in', () => {
  assert.deepEqual(ninthOf({ x: 0.5, y: 0.9 }), [2, 1]);
});
