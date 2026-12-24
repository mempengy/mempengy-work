import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinFirstParty } from '../../src/main/first-party';

test('a chat is signed by the persona unless a feature says whose it is', () => {
  assert.equal(joinFirstParty([{ id: 'plain' }]).actorOf('chat'), 'persona');
  assert.equal(joinFirstParty([{ id: 'members', actorOf: () => 'member:a' }]).actorOf('chat'), 'member:a');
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
    { id: 'one', hooks: { notes: () => ['a'] }, isReservedName: (name) => name === 'Ada', turnEnded: () => undefined },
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
    { id: 'two', describeChat: (threadId) => (threadId === 'a' ? 'member:Ada [idle]' : undefined) }
  ]);
  assert.equal(joined.describeChat('a'), 'member:Ada [idle]');
  assert.equal(joined.describeChat('b'), undefined);
});
