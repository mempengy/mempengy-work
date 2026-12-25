// What a feature's tool shows in the chat: a block of its own, drawn by the feature that owns it, and no row for the call.
import '../renderer/page-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatSlots } from '../../src/renderer/src/chat-slots';
import { a2uiRenderer } from '../../contrib/a2ui/renderer';
import { foldItem, type SessionItem } from '../../src/shared/session';
import { emptyState } from '../../src/shared/transcript';

const blocksOf = (items: SessionItem[]) => items.reduce((state, item) => foldItem(state, item, 1), emptyState()).blocks;

test('a call of a tool that draws in the chat has no row, and what it showed is one block', () => {
  const blocks = blocksOf([
    { kind: 'event', event: { type: 'tool_start', ns: [], call: { id: 'c1', name: 'a2ui_show', args: {} } } },
    { kind: 'event', event: { type: 'chat_view', feature: 'a2ui', payload: '{"root":"r"}' } },
    { kind: 'event', event: { type: 'tool_start', ns: [], call: { id: 'c2', name: 'echo', args: {} } } }
  ]);

  assert.deepEqual(
    blocks.map((block) => block.kind),
    ['chat_view', 'tool']
  );
  assert.deepEqual(blocks[0], { id: blocks[0].id, kind: 'chat_view', feature: 'a2ui', payload: '{"root":"r"}' });
});

test('the a2ui feature draws its own blocks once the window has started it', () => {
  delete chatSlots.chatViews;
  assert.equal(chatSlots.chatViews?.['a2ui'], undefined);
  a2uiRenderer.start?.();
  assert.equal(typeof chatSlots.chatViews?.['a2ui'], 'function');
});
