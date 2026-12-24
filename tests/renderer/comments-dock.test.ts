import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitsSideColumns } from '../../src/renderer/src/components/comments/dock';
import { createCommentsStore } from '../../src/renderer/src/components/comments/store';
import { activateTab, openTab } from '../../src/renderer/src/tabs';

const store = createCommentsStore();
const { comments, commentsDocked, commentsHidden, commentsOpen, commentsShown, hideComments, showComments, toggleComments } = store;
const openThread = { id: 1, parentId: null, resolved: false } as (typeof comments.value)[number];

test('the columns beside a document show from one width', () => {
  assert.equal(fitsSideColumns(1216), true);
  assert.equal(fitsSideColumns(1215), false);
});

test('a docked pane shows open comments by itself, until the user puts them away', () => {
  comments.value = [];
  commentsDocked.value = true;
  assert.equal(commentsShown.value, false, 'no comments, no column');

  comments.value = [openThread];
  assert.equal(commentsShown.value, true);
  hideComments();
  assert.equal(commentsShown.value, false);
  toggleComments();
  assert.equal(commentsShown.value, true);

  // A column that came by itself does not turn into an overlay when the pane narrows.
  commentsOpen.value = false;
  assert.equal(commentsShown.value, true);
  commentsDocked.value = false;
  assert.equal(commentsShown.value, false, 'closed by default over the text');
});

test('closing the comments over the text leaves the column alone', () => {
  commentsDocked.value = false;
  commentsHidden.value = false;
  showComments();
  hideComments();
  assert.equal(commentsHidden.value, false);
});

test('switching tabs closes the comments', () => {
  store.threadId.value = 'chat';
  const stopWatching = store.watchTab();
  openTab('chat', { kind: 'doc', id: 1 });
  openTab('chat', { kind: 'doc', id: 2 }, false);
  showComments();
  openTab('chat', { kind: 'doc', id: 3 }, false);
  assert.equal(commentsOpen.value, true, 'a tab added in the background changes nothing');

  activateTab('chat', 'doc:2');
  assert.equal(commentsOpen.value, false);
  stopWatching();
});

test('each split pane keeps its own comments open', () => {
  const left = createCommentsStore();
  const right = createCommentsStore();
  left.threadId.value = 'left';
  right.threadId.value = 'right';
  const stopWatching = [left.watchTab(), right.watchTab()];
  openTab('left', { kind: 'doc', id: 1 });
  openTab('right', { kind: 'doc', id: 2 });
  left.showComments();
  assert.equal(right.commentsOpen.value, false, 'opened in one pane only');

  openTab('right', { kind: 'doc', id: 3 });
  assert.equal(left.commentsOpen.value, true, 'another pane changing tabs changes nothing');
  stopWatching.forEach((stop) => stop());
});
