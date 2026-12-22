import { test } from 'node:test';
import assert from 'node:assert/strict';
import { huddleNoteText, isHuddleEcho, isHuddleLine } from '../../../src/shared/huddle/lines';

test("lines the huddle sends to the facilitator are not the user's messages", () => {
  assert.ok(isHuddleEcho('[Huddle] Critic posted:\nthe churn figure is thin'));
  assert.ok(isHuddleEcho('[Huddle] CFO asks you in thread 4 about "12%":\nwhy?'));
  assert.ok(isHuddleEcho('[Huddle] CFO replied in thread 4:\nbecause'));
  assert.ok(!isHuddleEcho('[Huddle] Thread 4 between A and B is full. Last two messages:\nx'), 'a full thread is worth a note');
  assert.ok(
    isHuddleEcho('[Huddle] The huddle has ended. Write the summary for the user with three headings. Do not call any tools.'),
    'instructions to the facilitator are not shown'
  );
  assert.ok(isHuddleEcho('[Huddle] Resumed. Continue where you stopped.'));
  assert.ok(isHuddleLine('[Huddle] Wrapping up. Finish.') && !isHuddleLine('Huddle with me'));
  assert.equal(huddleNoteText('[Huddle] Wrapping up.\nmore'), 'Wrapping up.');
});

test("the moderator trace holds its whole mind around a huddle, without the band's own lines", async () => {
  const { moderatorBlocks } = await import('../../../src/shared/huddle/lines');
  const block = (kind: string, extra = {}) => ({ id: 1, kind, ...extra }) as never;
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
