import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MEMBER_RULES, MEMBER_RULES_OPEN } from '@mempengy/shared/features/huddle/common/hats';

test('the open rules drop the blind round and keep the rest', () => {
  assert.notEqual(MEMBER_RULES_OPEN, MEMBER_RULES);
  assert.match(MEMBER_RULES, /before you read other members/);
  assert.doesNotMatch(MEMBER_RULES_OPEN, /before you read other members/);
  assert.match(MEMBER_RULES_OPEN, /artifact_read tools\. Then improve/);
  assert.equal(MEMBER_RULES_OPEN.length < MEMBER_RULES.length, true);
});
