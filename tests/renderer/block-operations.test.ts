import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffOperations, type BlockOperation } from '../../src/renderer/src/components/doc-editor/block-operations';
import type { DocBlock } from '../../src/renderer/src/components/doc-editor/markdown';

const block = (id: string, text: string, children: DocBlock[] = []): DocBlock => ({
  id,
  type: 'paragraph',
  props: {},
  content: [{ type: 'text', text, styles: {} }],
  children
});

/** Applies operations the way a store would: by ID, each after the block it names. */
function apply(blocks: DocBlock[], operations: BlockOperation[]): DocBlock[] {
  let result = [...blocks];
  const place = (item: DocBlock, after: string | null) => {
    const index = after === null ? 0 : result.findIndex((candidate) => candidate.id === after) + 1;
    result.splice(index, 0, item);
  };

  for (const operation of operations) {
    if (operation.kind === 'delete') {
      result = result.filter((candidate) => candidate.id !== operation.id);
    } else if (operation.kind === 'update') {
      result = result.map((candidate) => (candidate.id === operation.id ? operation.block : candidate));
    } else if (operation.kind === 'insert') {
      place(operation.block, operation.after);
    } else {
      const moved = result.find((candidate) => candidate.id === operation.id) as DocBlock;
      result = result.filter((candidate) => candidate.id !== operation.id);
      place(moved, operation.after);
    }
  }

  return result;
}

const kinds = (operations: BlockOperation[]) => operations.map((operation) => `${operation.kind}:${operation.id}`);

test('typing in one block is one update', () => {
  const before = [block('a', 'one'), block('b', 'two'), block('c', 'three')];
  const after = [block('a', 'one'), block('b', 'two!'), block('c', 'three')];
  const operations = diffOperations(before, after);
  assert.deepEqual(kinds(operations), ['update:b']);
  assert.deepEqual(apply(before, operations), after);
});

test('Enter in the middle of a block updates the first part and inserts the second after it', () => {
  const before = [block('a', 'hello world'), block('b', 'item')];
  const after = [block('a', 'hello'), block('n', ' world'), block('b', 'item')];
  const operations = diffOperations(before, after);
  assert.deepEqual(kinds(operations), ['update:a', 'insert:n']);
  assert.deepEqual(apply(before, operations), after);
});

test('Backspace at the start of a block deletes it and updates the one before', () => {
  const before = [block('a', 'hello'), block('n', ' world'), block('b', 'item')];
  const after = [block('a', 'hello world'), block('b', 'item')];
  const operations = diffOperations(before, after);
  assert.deepEqual(kinds(operations), ['delete:n', 'update:a']);
  assert.deepEqual(apply(before, operations), after);
});

test('a block moved down is one move and no update', () => {
  const before = [block('a', '1'), block('b', '2'), block('c', '3'), block('d', '4')];
  const after = [block('b', '2'), block('c', '3'), block('d', '4'), block('a', '1')];
  const operations = diffOperations(before, after);
  assert.deepEqual(kinds(operations), ['move:a']);
  assert.deepEqual(apply(before, operations), after);
});

test('a block moved and edited keeps its ID', () => {
  const before = [block('a', '1'), block('b', '2'), block('c', '3')];
  const after = [block('c', '3 edited'), block('a', '1'), block('b', '2')];
  const operations = diffOperations(before, after);
  assert.deepEqual(kinds(operations), ['move:c', 'update:c']);
  assert.deepEqual(apply(before, operations), after);
});

test('a nested change is an update of the top-level block that holds it', () => {
  const before = [block('a', 'parent', [block('x', 'child')]), block('b', 'two')];
  const after = [block('a', 'parent', [block('x', 'child typed')]), block('b', 'two')];
  const operations = diffOperations(before, after);
  assert.deepEqual(kinds(operations), ['update:a']);
  assert.deepEqual(apply(before, operations), after);
});

test('Tab under the block above deletes the nested one at top level and updates its new parent', () => {
  const before = [block('a', 'parent'), block('b', 'item')];
  const after = [block('a', 'parent', [block('b', 'item')])];
  const operations = diffOperations(before, after);
  assert.deepEqual(kinds(operations), ['delete:b', 'update:a']);
  assert.deepEqual(apply(before, operations), after);
});

test('a paste is inserts in order, and an unchanged document is no operations', () => {
  const before = [block('a', '1'), block('b', '2')];
  const after = [block('a', '1'), block('p', 'x'), block('q', 'y'), block('b', '2')];
  const operations = diffOperations(before, after);
  assert.deepEqual(kinds(operations), ['insert:p', 'insert:q']);
  assert.deepEqual(apply(before, operations), after);
  assert.deepEqual(diffOperations(after, after), []);
});

test('a shuffle of many blocks still applies to the same result', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const before = ids.map((id) => block(id, id));
  const after = ['e', 'a', 'g', 'b', 'c', 'f', 'd'].map((id) => block(id, id));
  assert.deepEqual(apply(before, diffOperations(before, after)), after);
});
