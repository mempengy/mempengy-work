import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentActor, agentIdOf, toActor } from '../../src/shared/actor';

test('an agent actor carries the thread id of the agent and reads back', () => {
  assert.equal(agentActor('th-7'), 'agent:th-7');
  assert.equal(agentIdOf('agent:th-7'), 'th-7');
  assert.equal(agentIdOf('member:th-7'), 'th-7'); // how rows saved before the rename say it
});

test('agentIdOf returns null for every actor that is not an agent', () => {
  assert.equal(agentIdOf('user'), null);
  assert.equal(agentIdOf('persona'), null);
  assert.equal(agentIdOf('agent'), null);
  assert.equal(agentIdOf(''), null);
});

test('toActor keeps user and agent actors', () => {
  assert.equal(toActor('user'), 'user');
  assert.equal(toActor('agent:th-7'), 'agent:th-7');
  assert.equal(toActor('member:th-7'), 'agent:th-7');
});

test('toActor turns agent, null, undefined and unknown text into the persona', () => {
  assert.equal(toActor('agent'), 'persona');
  assert.equal(toActor('persona'), 'persona');
  assert.equal(toActor(null), 'persona');
  assert.equal(toActor(undefined), 'persona');
  assert.equal(toActor('something else'), 'persona');
});
