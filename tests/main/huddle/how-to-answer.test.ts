import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  commentRequest,
  consultRequest,
  facilitatorMessage,
  formatMessage,
  HOW_TO_ANSWER,
  HUDDLE_NOTE,
  MODERATOR_HINT,
  REPLY_FIRST,
  REPLY_IF_MISSED,
  RESUMED,
  WRAP_UP
} from '../../../src/main/huddle/prompts';
import type { MessageRow } from '../../../src/main/huddle/store';

const message = (fields: Partial<MessageRow>) =>
  ({ id: 7, from: 'member:critic', to: null, rootId: null, artifactId: null, quote: '', body: 'The price looks high.', ...fields }) as MessageRow;
const forMember = (fields: Partial<MessageRow>) => formatMessage(message(fields), () => 'Critic', true);
const lastLine = (text: string) => text.split('\n').at(-1);

test('every message to an expert ends by saying how to answer it', () => {
  assert.equal(lastLine(forMember({})), HOW_TO_ANSWER.room);
  assert.equal(lastLine(forMember({ from: 'user', to: 'legal' })), HOW_TO_ANSWER.user);
  assert.equal(lastLine(forMember({ to: 'legal' })), HOW_TO_ANSWER.question(7));
  assert.equal(lastLine(forMember({ to: 'legal', rootId: 4 })), HOW_TO_ANSWER.threadReply(4));
  assert.equal(lastLine(WRAP_UP), HOW_TO_ANSWER.wrapUp);
  assert.equal(lastLine(RESUMED), HOW_TO_ANSWER.resumed);
  assert.equal(lastLine(consultRequest('Sam', 'Is it fair?', '- Critic: no')), HOW_TO_ANSWER.followUp);
  assert.equal(lastLine(commentRequest({ userName: 'Sam', personaName: 'Pengy', commentId: 3, body: 'Is it fair?' })), HOW_TO_ANSWER.comment(3));
});

test('a private message from the facilitator is answered in the chat only when it asks for that', () => {
  assert.equal(lastLine(facilitatorMessage('Pengy', 'Keep it in your document.', false)), HOW_TO_ANSWER.privateTask);
  assert.equal(lastLine(facilitatorMessage('Pengy', 'The user asks if the price is fair.', true)), HOW_TO_ANSWER.privateForChat);
});

test('the facilitator is not told how an expert answers', () => {
  assert.doesNotMatch(
    formatMessage(message({}), () => 'Critic'),
    /How to answer/
  );
});

test('the facilitator is told to send its decisions to the experts, who do not see what it writes in the chat', () => {
  for (const prompt of [MODERATOR_HINT, HUDDLE_NOTE]) {
    assert.match(prompt, /write the decision.*send it to each expert it affects with the huddle_tell tool/);
  }
});

test('the facilitator is told to reply to the user before it acts, and to stay quiet otherwise', () => {
  for (const prompt of [MODERATOR_HINT, HUDDLE_NOTE]) {
    assert.ok(prompt.includes(REPLY_FIRST));
    assert.doesNotMatch(prompt, /after you have acted/);
  }

  assert.match(REPLY_FIRST, /reply before you act/);
  assert.match(REPLY_IF_MISSED, /^Write no text about it/);
});
