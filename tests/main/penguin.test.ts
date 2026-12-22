import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HEADWEAR, OUTFITS, penguinSvg } from '../../src/themes/pengy-default/visuals/avatar-parts';
import { PRESET_HATS } from '../../src/shared/huddle/hats';

test('every preset expert wears a headwear and an outfit that exist', () => {
  for (const h of PRESET_HATS) {
    assert.ok(h.avatar, `${h.id} has an avatar`);
    assert.ok(h.avatar!.headwear in HEADWEAR, `${h.id} headwear ${h.avatar!.headwear}`);
    assert.ok(h.avatar!.outfit in OUTFITS, `${h.id} outfit ${h.avatar!.outfit}`);
  }
});

test('the penguin draws the body first, then the outfit and headwear, tinted in the colour', () => {
  const svg = penguinSvg('#e8590c', 'beret', 'apron');
  const body = svg.indexOf('fill="#2b2d42"');
  const outfit = svg.indexOf('M24 44 H40 V58 H24Z');
  const beret = svg.indexOf('ellipse cx="30" cy="14"');
  assert.ok(body > 0 && body < outfit && outfit < beret);
  assert.ok(svg.includes('fill="#e8590c"'), 'the outfit takes the colour');
  assert.ok(!svg.includes('__C__'));
});
