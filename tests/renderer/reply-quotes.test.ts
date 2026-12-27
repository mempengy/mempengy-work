import './page-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findReplyQuotes } from '@mempengy/features/huddle/window/reply-quotes';
import type { Block } from '@mempengy/shared/transcript';
import { toFeatureBlock } from '@mempengy/shared/features/huddle/common/blocks';

const user = (id: number, text: string): Block => ({ id, kind: 'user', text });
const reply = (id: number): Block => ({ id, kind: 'text', text: 'Sure.', streaming: false });
const post = (id: number, answers?: number): Block =>
  toFeatureBlock({ id, kind: 'huddle_post', from: 'agent:a', name: 'Critic', text: 'No.', mentions: [], answers });

test('the persona’s first words after a message that names it quote that message, once', () => {
  const quotes = findReplyQuotes([user(1, '@Pengy what now?'), reply(2), reply(3)], 'Pengy');

  assert.deepEqual([...quotes], [[2, { blockId: 1, text: '@Pengy what now?' }]]);
});

test('a later message that does not name the persona leaves nothing to quote', () => {
  const quotes = findReplyQuotes([user(1, '@Pengy wait'), user(2, 'never mind'), reply(3)], 'Pengy');

  assert.equal(quotes.size, 0);
});

test('huddle lines do not count as something the user said since', () => {
  const quotes = findReplyQuotes([user(1, '@Pengy sum up'), user(2, '[Huddle] Critic finished.'), reply(3)], 'Pengy');

  assert.equal(quotes.get(3)?.blockId, 1);
});

test('an expert’s post quotes the user message it says it answers, counting every user message', () => {
  const quotes = findReplyQuotes([user(1, '[Huddle] x'), user(2, '@Critic thoughts?'), user(3, '@Critic and this?'), post(4, 2), post(5)], 'Pengy');

  assert.deepEqual([...quotes], [[4, { blockId: 3, text: '@Critic and this?' }]]);
});
