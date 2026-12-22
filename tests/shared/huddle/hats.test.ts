import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MEMBER_TOOLS, MEMBER_RULES, PRESET_HATS } from '../../../src/shared/huddle/hats';

test('preset hat ids are unique and each colour is 2 to 8', () => {
  const ids = PRESET_HATS.map((h) => h.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(PRESET_HATS.length, 6);
  for (const h of PRESET_HATS) {
    assert.ok(h.color >= 2 && h.color <= 8, `${h.id} colour ${h.color}`);
  }
});

test('member tools are listed once each', () => {
  assert.equal(new Set(MEMBER_TOOLS).size, MEMBER_TOOLS.length);
});

test('member rules keep the persona placeholder for build time', () => {
  assert.ok(MEMBER_RULES.includes('{persona}'));
});
