import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memberActor, memberIdOf, toActor } from '../../src/shared/actor';

test('a member actor carries the member thread id and reads back', () => {
  assert.equal(memberActor('th-7'), 'member:th-7');
  assert.equal(memberIdOf('member:th-7'), 'th-7');
});

test('memberIdOf returns null for every actor that is not a member', () => {
  assert.equal(memberIdOf('user'), null);
  assert.equal(memberIdOf('persona'), null);
  assert.equal(memberIdOf('agent'), null);
  assert.equal(memberIdOf(''), null);
});

test('toActor keeps user and member actors', () => {
  assert.equal(toActor('user'), 'user');
  assert.equal(toActor('member:th-7'), 'member:th-7');
});

test('toActor turns agent, null, undefined and unknown text into the persona', () => {
  assert.equal(toActor('agent'), 'persona');
  assert.equal(toActor('persona'), 'persona');
  assert.equal(toActor(null), 'persona');
  assert.equal(toActor(undefined), 'persona');
  assert.equal(toActor('something else'), 'persona');
});
