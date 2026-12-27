import './page-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addQuote, quotesOf, removeQuote } from '../../src/renderer/src/quotes';
import { focusOf, huddleOf, replyingOf, setFocus, setReplying } from '../../contrib/huddle/window/state';

test('a passage is quoted into one composer only', () => {
  addQuote('left', 'a passage');
  assert.deepEqual(quotesOf('right'), []);
  removeQuote('left', 0);
  assert.deepEqual(quotesOf('left'), []);
});

test('each chat keeps who it is talking to and who has not replied', () => {
  setFocus('left', { hatId: 'critic', name: 'Critic' });
  setReplying('left', ['Critic']);
  assert.equal(focusOf('right'), null);
  assert.deepEqual(replyingOf('right'), []);
  assert.equal(huddleOf('right'), null);
});
