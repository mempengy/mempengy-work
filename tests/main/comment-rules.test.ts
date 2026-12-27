import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askMessage, isAskFor } from '@mempengy/shared/comment-asks';
import { linkMentions, mentionedNames, splitMentions, unanswered } from '@mempengy/shared/comment-rules';

const names = ['Pengy', 'Budget analyst'];

test('a text mentions none, one or several of the names', () => {
  assert.deepEqual(mentionedNames('Check this', names), []);
  assert.deepEqual(mentionedNames('@Budget analyst check', names), ['Budget analyst']);
  assert.deepEqual(mentionedNames('@pengy and @Budget analyst', names), names);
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

test('a full expert name is linked, spaces and all, and the longer of two names wins', () => {
  const names = ['Legal', 'Legal Counsel', 'Crisis PR & Brand'];
  assert.equal(
    linkMentions('For @Crisis PR & Brand and @Legal Counsel.', names),
    'For [@Crisis PR & Brand](#mention:Crisis%20PR%20%26%20Brand) and [@Legal Counsel](#mention:Legal%20Counsel).'
  );
  assert.equal(linkMentions('Nobody here.', names), 'Nobody here.');
});
