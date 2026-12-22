// The flow editor's edits and its undo, without a canvas.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addNode,
  copySelected,
  pasteCopied,
  removeSelected,
  updateEdge,
  updateNode,
  type Graph
} from '../../src/renderer/src/components/flow-editor/graph-edits';
import { History } from '../../src/renderer/src/components/flow-editor/history';
import { layoutFlow } from '../../src/renderer/src/components/flow-editor/model';

/** a -> b -> c, with the named ones selected. */
function chain(...selected: string[]): Graph {
  const { nodes, edges } = layoutFlow({
    direction: 'LR',
    nodes: ['a', 'b', 'c'].map((id, i) => ({ id, label: id.toUpperCase(), x: i * 300, y: 0 })),
    edges: [
      { id: 'ab', source: 'a', target: 'b', label: 'yes' },
      { id: 'bc', source: 'b', target: 'c' }
    ]
  });
  const mark = <Item extends { id: string }>(item: Item) => ({ ...item, selected: selected.includes(item.id) });

  return { nodes: nodes.map(mark), edges: edges.map(mark) };
}

const idsOf = (items: { id: string }[]) => items.map((item) => item.id);
const linksOf = ({ edges }: Graph) => edges.map((edge) => `${edge.source}>${edge.target}`);

test('removing a node takes its connections with it', () => {
  const next = removeSelected(chain('a')) as Graph;
  assert.deepEqual([idsOf(next.nodes), idsOf(next.edges)], [['b', 'c'], ['bc']]);
  const named = removeSelected(chain(), { edgeId: 'ab' }) as Graph;
  assert.deepEqual([idsOf(named.nodes), idsOf(named.edges)], [['a', 'b', 'c'], ['bc']]);
});

test('nothing selected removes nothing, and the last node stays', () => {
  assert.equal(removeSelected(chain()), undefined);
  assert.equal(removeSelected(chain('a', 'b', 'c')), 'last-node');
});

test('a node dropped on a connection splits it, and the label stays on the first half', () => {
  const next = addNode(chain('a'), { kind: 'decision', position: { x: 1, y: 2 }, direction: 'LR' }, { splitEdgeId: 'ab' });
  assert.deepEqual(linksOf(next), ['b>c', `a>${next.nodeId}`, `${next.nodeId}>b`]);
  assert.deepEqual(
    next.edges.map((edge) => edge.label),
    [undefined, 'yes', undefined]
  );
  assert.deepEqual(idsOf(next.nodes.filter((node) => node.selected)), [next.nodeId]);
});

test('a node pulled out of another one is connected to it', () => {
  const next = addNode(chain(), { kind: 'default', position: { x: 0, y: 0 }, direction: 'LR' }, { from: { id: 'c' } });
  assert.equal(linksOf(next).at(-1), `c>${next.nodeId}`);
});

test('a paste copies the nodes and the connections between them, further down each time', () => {
  const graph = chain('a', 'b');
  const copied = copySelected(graph)!;
  assert.deepEqual([idsOf(copied.nodes), idsOf(copied.edges)], [['a', 'b'], ['ab']]);
  const next = pasteCopied(graph, copied, 2);
  const [newA, newB] = next.nodes.slice(3);
  assert.deepEqual(newA.position, { x: 64, y: 64 });
  assert.equal(linksOf(next).at(-1), `${newA.id}>${newB.id}`);
  assert.deepEqual(idsOf(next.nodes.filter((node) => node.selected)), [newA.id, newB.id]);
  assert.equal(new Set(idsOf([...next.nodes, ...next.edges])).size, 8);
  assert.equal(copySelected(chain('ab')), undefined, 'a connection alone is not copied');
});

test('an update changes one item and leaves the old graph as it was', () => {
  const graph = chain();
  const before = structuredClone(graph);
  assert.deepEqual(
    updateNode(graph.nodes, 'b', { label: 'New' }).map((node) => node.data.label),
    ['A', 'New', 'C']
  );
  assert.equal(updateEdge(graph.edges, 'ab', { label: undefined, animated: true })[0].animated, true);
  assert.deepEqual(graph, before);
});

test('undo and redo walk the same states, and a new change drops what was undone', () => {
  const history = new History<string>();
  history.push('one');
  history.push('two');
  assert.equal(history.undo('three'), 'two');
  assert.equal(history.undo('two'), 'one');
  assert.equal(history.undo('one'), undefined);
  assert.equal(history.redo('one'), 'two');
  assert.deepEqual(history.counts, { undo: 1, redo: 1 });
  history.push('two');
  assert.equal(history.redo('changed'), undefined);
  for (let i = 0; i < 150; i++) {
    history.push(String(i));
  }

  assert.equal(history.counts.undo, 100);
});
