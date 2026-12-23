import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askMessage, isAskFor } from '../../src/shared/comment-asks';
import { isAwaitingReview, mentionedNames, replyStart, splitMentions, unanswered } from '../../src/shared/comment-rules';

const names = ['Pengy', 'Budget analyst'];

test('a text mentions none, one or several of the names', () => {
  assert.deepEqual(mentionedNames('Check this', names), []);
  assert.deepEqual(mentionedNames('@Budget analyst check', names), ['Budget analyst']);
  assert.deepEqual(mentionedNames('@pengy and @Budget analyst', names), names);
});

test('a reply mentions the author, except when that is yourself', () => {
  assert.equal(replyStart({ isUser: false, name: 'Budget analyst' }), '@Budget analyst ');
  assert.equal(replyStart({ isUser: true, name: 'You' }), '');
});

test('mentions are cut out of the text as their own pieces', () => {
  assert.deepEqual(splitMentions('Ask @Budget analyst, not me@pengy.test', names), [
    { text: 'Ask ', isMention: false },
    { text: '@Budget analyst', isMention: true },
    { text: ', not me@pengy.test', isMention: false }
  ]);
});

test('a thread waits for those asked until each writes', () => {
  const entries = [
    { id: 1, isUser: true, authorName: 'You', body: '@Pengy @Budget analyst check' },
    { id: 2, isUser: false, authorName: 'Budget analyst', body: 'Done, ask @Pengy' }
  ];
  assert.deepEqual([...unanswered(entries, names)], [[1, ['Pengy']]]);
});

test('the message asking about a thread is recognised for that thread alone', () => {
  const message = askMessage({ id: 1, quote: 'High.', body: 'why? see comment #2' });
  assert.ok(isAskFor(message, 1));
  assert.ok(!isAskFor(message, 2));
  assert.ok(!isAskFor(askMessage({ id: 12, body: 'x' }), 1));
  assert.ok(!isAskFor(`@Budget analyst ${message}`, 1));
});

test("only the user's open thread that someone else answered last awaits review", () => {
  const thread = { author: 'user', resolved: false };
  assert.ok(isAwaitingReview(thread, [{ author: 'persona' }]));
  assert.ok(!isAwaitingReview(thread, [{ author: 'persona' }, { author: 'user' }]));
  assert.ok(!isAwaitingReview({ author: 'persona', resolved: false }, [{ author: 'persona' }]));
});
