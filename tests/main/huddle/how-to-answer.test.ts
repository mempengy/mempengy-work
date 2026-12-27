import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  commentRequest,
  consultRequest,
  facilitatorMessage,
  formatMessage,
  HOW_TO_ANSWER,
  HUDDLE_MODE_NOTE,
  HUDDLE_NOTE,
  MODERATOR_HINT,
  REPLY_FIRST,
  REPLY_IF_MISSED,
  RESUMED,
  SCOPE_FIRST,
  WRAP_UP
} from '@mempengy/features/huddle/server/prompts';
import type { MessageRow } from '@mempengy/features/huddle/server/store';

const message = (fields: Partial<MessageRow>) =>
  ({ id: 7, from: 'agent:critic', to: null, rootId: null, artifactId: null, quote: '', body: 'The price looks high.', ...fields }) as MessageRow;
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

test('the facilitator settles the scope before it hatches experts or proposes a Huddle session, in Huddle mode too', () => {
  for (const prompt of [HUDDLE_NOTE, HUDDLE_MODE_NOTE]) {
    assert.ok(prompt.includes(SCOPE_FIRST));
  }

  assert.doesNotMatch(HUDDLE_MODE_NOTE, /first action/);
  const [scope, hatch, start] = ['1. Scope first', '2. If you have the huddle_hatch tool', '3. Then call the huddle_start tool'].map((step) =>
    HUDDLE_MODE_NOTE.indexOf(step)
  );
  assert.ok(scope >= 0 && scope < hatch && hatch < start);
});

test('scoping asks about what the facilitator would have to assume, also when the user leaves the experts to it', () => {
  assert.match(SCOPE_FIRST, /Your own guess is not an answer/);
  assert.match(SCOPE_FIRST, /Leaving the choice of experts to you does not settle the scope/);
  assert.match(SCOPE_FIRST, /If nothing that matters is left to assume, ask nothing/);
});

test('scoping may ask again, stops when the user skips or has a proposal, and puts the answers in the goal', () => {
  assert.match(SCOPE_FIRST, /ask again/);
  assert.doesNotMatch(SCOPE_FIRST, /ask_user tool once|only once/);
  assert.match(SCOPE_FIRST, /If the user skips the questions, ask no more and go on/);
  assert.match(SCOPE_FIRST, /revise it without new questions/);
  assert.match(SCOPE_FIRST, /into the goal argument of the huddle_start tool/);
});
