import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grantedParts } from '../../src/main/contrib-host/privileged';
import { joinFirstParty } from '../../src/main/first-party';

test('a chat is signed by the persona unless a feature says whose it is', () => {
  assert.equal(joinFirstParty([{ id: 'plain' }]).actorOf('chat'), 'persona');
  assert.equal(joinFirstParty([{ id: 'members', actorOf: () => 'agent:a' }]).actorOf('chat'), 'agent:a');
});

test('two features cannot both say who signed a document', () => {
  assert.throws(
    () =>
      joinFirstParty([
        { id: 'one', actorOf: () => 'user' },
        { id: 'two', actorOf: () => 'persona' }
      ]),
    /one and two/
  );
});

test('the parts every feature may have are gathered in order', () => {
  const joined = joinFirstParty([
    { id: 'one', hooks: { notes: () => ['a'] }, isReservedName: (name) => name === 'Ada', listen: () => undefined },
    { id: 'two', hooks: { notes: () => ['b'] } }
  ]);

  assert.equal(joined.hooks.length, 2);
  assert.equal(joined.isReservedName('Ada'), true);
  assert.equal(joined.isReservedName('Bob'), false);
  assert.deepEqual(joined.tools(), []);
});

test('what features say about a chat comes from the first that has something to say', () => {
  const joined = joinFirstParty([
    { id: 'one', describeChat: () => undefined },
    { id: 'two', describeChat: (threadId) => (threadId === 'a' ? 'agent:Ada [idle]' : undefined) }
  ]);
  assert.equal(joined.describeChat('a'), 'agent:Ada [idle]');
  assert.equal(joined.describeChat('b'), undefined);
});

test('a part that needs a capability is given only to a listed feature that declares it', () => {
  const parts = { actorOf: () => 'agent:a' as const, isReservedName: () => true, tools: () => [] };
  // Not on the list: only what needs nothing.
  assert.deepEqual(Object.keys(grantedParts('stranger', ['participants'], parts).granted), ['tools']);
  // On the list but undeclared.
  assert.deepEqual(grantedParts('huddle', [], parts).refused, ['actorOf', 'isReservedName']);
  // Both.
  assert.deepEqual(grantedParts('huddle', ['participants'], parts).refused, []);
});
