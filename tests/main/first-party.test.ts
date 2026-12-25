import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grantedParts } from '../../src/main/contrib-host/privileged';
import { joinExtensions, joinFirstParty } from '../../src/main/first-party';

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

test('a part that needs a capability is given only to a feature that declares it', () => {
  const parts = { actorOf: () => 'agent:a' as const, isReservedName: () => true, tools: () => [] };
  // Undeclared: only what needs nothing.
  assert.deepEqual(Object.keys(grantedParts([], parts).granted), ['tools']);
  assert.deepEqual(grantedParts([], parts).refused, ['actorOf', 'isReservedName']);
  // Declared.
  assert.deepEqual(grantedParts(['participants'], parts).refused, []);
});

test('a card one feature waits on stays waited on when several features add to the agent', () => {
  const call = { tool: 'a_tool', callId: 'c', args: {}, threadId: 't' };
  const joined = joinExtensions([{ promptNote: () => '' }, { awaitsAnswer: (asked) => asked.tool === 'a_tool' }])!;
  assert.equal(joined.awaitsAnswer!(call), true);
  assert.equal(joined.awaitsAnswer!({ ...call, tool: 'other' }), false);
});

test('several features add to the agent: notes and guards add up, a refusal comes from the first that has one', () => {
  const joined = joinExtensions([
    { promptNote: () => ' one', middleware: () => [], refusalFor: () => undefined },
    { promptNote: () => ' two', promptNoteInEveryMode: () => ' every', refusalFor: () => 'not now' }
  ])!;
  assert.equal(joined.promptNote!(new Set()), ' one two');
  assert.equal(joined.promptNoteInEveryMode!(new Set()), ' every');
  assert.equal(joined.refusalFor!('t'), 'not now');
  assert.equal(joinExtensions([]), undefined);
  assert.throws(() => joinExtensions([{ roleOnlyTools: { names: ['a'], instead: 'x' } }, { roleOnlyTools: { names: ['b'], instead: 'y' } }]), /roleOnlyTools/);
});
