import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MEMBER_TOOLS, MEMBER_RULES, PRESET_HATS } from '@mempengy/shared/features/huddle/common/hats';

test('preset hat ids are unique and each colour is 2 to 8', () => {
  const ids = PRESET_HATS.map((hat) => hat.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(PRESET_HATS.length, 6);
  for (const hat of PRESET_HATS) {
    assert.ok(hat.color >= 2 && hat.color <= 8, `${hat.id} colour ${hat.color}`);
  }
});

test('member tools are listed once each', () => {
  assert.equal(new Set(MEMBER_TOOLS).size, MEMBER_TOOLS.length);
});

test('member rules keep the persona placeholder for build time', () => {
  assert.ok(MEMBER_RULES.includes('{persona}'));
});
