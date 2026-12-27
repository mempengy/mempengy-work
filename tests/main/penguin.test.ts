import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EYEWEAR, HEADWEAR, OUTFITS, PROPS, penguinSvg } from '@mempengy/themes/pengy-default/visuals/avatar-parts';
import { EYEWEAR_IDS, HEADWEAR_IDS, OUTFIT_IDS, PROP_IDS, normalizeLook } from '@mempengy/themes/avatar-ids';
import { PRESET_HATS } from '@mempengy/shared/features/huddle/common/hats';

test('every saved id has a drawing, and every preset wears ids that exist', () => {
  assert.deepEqual(Object.keys(HEADWEAR).sort(), [...HEADWEAR_IDS].sort());
  assert.deepEqual(Object.keys(EYEWEAR).sort(), [...EYEWEAR_IDS].sort());
  assert.deepEqual(Object.keys(OUTFITS).sort(), [...OUTFIT_IDS].sort());
  assert.deepEqual(Object.keys(PROPS).sort(), [...PROP_IDS].sort());
  for (const hat of PRESET_HATS) {
    const look = normalizeLook(hat.avatar!);
    assert.ok(look.headwear in HEADWEAR && look.eyewear in EYEWEAR && look.outfit in OUTFITS && look.prop in PROPS, hat.id);
  }
});

test('glasses saved as headwear are worn as eyewear', () => {
  assert.deepEqual(normalizeLook({ headwear: 'glasses', outfit: 'scarf' }), { headwear: 'none', eyewear: 'glasses', outfit: 'scarf', prop: 'none' });
});

test('a small penguin is a bust with a rim and no prop', () => {
  const look = { headwear: 'beret', outfit: 'apron', prop: 'palette' };
  const large = penguinSvg('#e8590c', look, 40);
  const small = penguinSvg('#e8590c', look, 18);
  assert.ok(large.markup.includes(PROPS.palette) && !large.markup.includes('#e8590c'));
  assert.ok(!small.markup.includes(PROPS.palette) && small.markup.includes('stroke="#e8590c"'));
  assert.notEqual(small.viewBox, large.viewBox);
});

test('an unknown id draws as none', () => {
  assert.equal(penguinSvg('#000', { headwear: 'nope', outfit: 'nope' }, 40).markup, penguinSvg('#000', { headwear: 'none', outfit: 'none' }, 40).markup);
});
