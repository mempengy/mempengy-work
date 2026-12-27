import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaMessage, boxBetween, cropOf, isSelection, popupAt } from '@mempengy/shared/features/browser/common/area';

const slot = { width: 800, height: 600 };

test('a box can be dragged in any direction and stays inside the slot', () => {
  assert.deepEqual(boxBetween({ x: 300, y: 200 }, { x: 100, y: 50 }, slot), { x: 100, y: 50, width: 200, height: 150 });
  assert.deepEqual(boxBetween({ x: 700, y: 500 }, { x: 900, y: -20 }, slot), { x: 700, y: 0, width: 100, height: 500 });
});

test('a tiny box is not a selection', () => {
  assert.equal(isSelection({ x: 0, y: 0, width: 3, height: 90 }), false);
  assert.equal(isSelection({ x: 0, y: 0, width: 8, height: 8 }), true);
});

test('the crop follows the screenshot resolution and is capped', () => {
  assert.deepEqual(cropOf({ x: 10, y: 20, width: 100, height: 50 }, slot, { width: 1600, height: 1200 }), {
    source: { x: 20, y: 40, width: 200, height: 100 },
    out: { width: 200, height: 100 }
  });
  assert.deepEqual(cropOf({ x: 0, y: 0, width: 800, height: 600 }, slot, { width: 3200, height: 2400 }).out, { width: 2000, height: 1500 });
});

test('the popup goes below, above, or over the bottom, and never off the side', () => {
  const popup = { width: 280, height: 100 };
  assert.deepEqual(popupAt({ x: 700, y: 100, width: 80, height: 80 }, popup, slot), { x: 512, y: 188 });
  assert.deepEqual(popupAt({ x: 10, y: 480, width: 80, height: 100 }, popup, slot), { x: 10, y: 372 });
  assert.deepEqual(popupAt({ x: 10, y: 20, width: 80, height: 570 }, popup, slot), { x: 10, y: 492 });
});

test('the message drops the query and fragment', () => {
  assert.equal(
    areaMessage(' what is this? ', 'https://a.example/p?token=1#x', 'b_1'),
    'what is this?\n\n(Selected area of https://a.example/p, browser tab b_1)'
  );
  assert.match(areaMessage('q', '', 'b_1'), /Selected area of the browser page/);
});
