import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toFeatureBlock } from '@mempengy/shared/features/huddle/common/blocks';
import { addressedText, isHuddleLine } from '@mempengy/shared/features/huddle/common/lines';

test("a line the huddle sends to the facilitator is told apart from the user's message", () => {
  assert.ok(isHuddleLine('[Huddle] Wrapping up. Finish.'));
  assert.ok(!isHuddleLine('Huddle with me'));
});

test("the moderator trace holds its whole mind around a huddle, without the band's own lines", async () => {
  const { moderatorBlocks } = await import('@mempengy/shared/features/huddle/common/lines');
  const block = (kind: string, extra = {}) =>
    (kind.startsWith('huddle_') ? toFeatureBlock({ id: 1, kind, ...extra } as never) : { id: 1, kind, ...extra }) as never;
  const kinds = (xs: unknown[]) => xs.map((entry) => (entry as { kind: string }).kind);
  const user = (text: string) => block('user', { text });
  const blocks = [
    user('earlier chat'),
    block('text'),
    user('Huddle on pricing'),
    block('thought'),
    block('tool'),
    block('huddle_marker', { at: 'start' }),
    block('thought'),
    block('tool'),
    block('text'),
    block('huddle_post'),
    user('[Huddle] Critic posted:\nx'),
    block('thought'),
    block('huddle_marker', { at: 'end' }),
    user('[Huddle] The Huddle session has ended.'),
    block('tool'),
    block('text'),
    user('thanks'),
    block('text')
  ];
  assert.deepEqual(kinds(moderatorBlocks(blocks)), ['user', 'thought', 'tool', 'thought', 'tool', 'text', 'user', 'thought', 'user', 'tool', 'text']);
});

test('a message sent to a member it does not name begins with their @name', () => {
  assert.equal(addressedText({ text: 'Is it binding?', mentions: ['CFO'] }), '@CFO Is it binding?');
  assert.equal(addressedText({ text: '- one\n- two', mentions: ['CFO'] }), '@CFO\n\n- one\n- two');
  assert.equal(addressedText({ text: 'Ask @cfo again', mentions: ['CFO'] }), 'Ask @cfo again');
  assert.equal(addressedText({ text: 'Fair hit.', mentions: ['CFO'], quote: {} }), 'Fair hit.');
  assert.equal(addressedText({ text: 'To the room.', mentions: [] }), 'To the room.');
});
