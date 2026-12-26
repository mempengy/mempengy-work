import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence/sqlite-dialect';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';
import { CommentStore } from '../../src/main/comments';
import { ArtifactSession } from '../../src/main/agent/tools/artifact-session';
import { artifactFlowTools } from '../../contrib/flow/server/tools';
import { parseFlow, serializeFlow } from '../../contrib/flow/common/flow';

async function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(wrapSqliteDatabase(db));
  const tools = Object.fromEntries(
    artifactFlowTools(new ArtifactSession(store, new CommentStore(wrapSqliteDatabase(db)), undefined, { resourceThreadId: (id) => id, actorOf: () => 'persona' })).map((tool) => [
      tool.name,
      tool
    ])
  );
  const patch = async (ops: unknown[]) =>
    String(
      await (tools.flow_patch as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(
        { ops },
        { configurable: { thread_id: 't1' } }
      )
    );
  const flow = (await store.create(
    't1',
    'Process',
    serializeFlow({
      nodes: [
        { id: 'a', label: 'Start', type: 'input', x: 10, y: 20 },
        { id: 'b', label: 'Review', x: 200, y: 20 },
        { id: 'c', label: 'Ship', type: 'output', x: 400, y: 20 }
      ],
      edges: [
        { id: 'e1', source: 'a', target: 'b' },
        { id: 'e2', source: 'b', target: 'c' }
      ]
    }),
    { kind: 'flow' }
  ));
  const read = async () => parseFlow((await store.get('t1', flow.id))!.markdown);

  return { store, flow, patch, read };
}

test('add_node adds a node and add_edge connects it', async () => {
  const { patch, read } = await setup();
  const out = await patch([
    { op: 'add_node', node: { id: 'd', label: 'Archive' } },
    { op: 'add_edge', edge: { source: 'c', target: 'd' } }
  ]);
  assert.match(out, /Patched flow artifact/);
  const flow = await read();
  assert.deepEqual(
    flow.nodes.map((node) => node.id),
    ['a', 'b', 'c', 'd']
  );
  assert.ok(flow.edges.some((e) => e.source === 'c' && e.target === 'd'));
});

test('update_node changes only the fields it is given and keeps the position', async () => {
  const { patch, read } = await setup();
  await patch([{ op: 'update_node', id: 'b', changes: { label: 'Check' } }]);
  const nodeB = (await read()).nodes.find((node) => node.id === 'b')!;
  assert.equal(nodeB.label, 'Check');
  assert.equal(nodeB.x, 200);
  assert.equal(nodeB.y, 20);
});

test('remove_node removes the node and its edges', async () => {
  const { patch, read } = await setup();
  await patch([{ op: 'remove_node', id: 'b' }]);
  const flow = await read();
  assert.deepEqual(
    flow.nodes.map((node) => node.id),
    ['a', 'c']
  );
  assert.equal(flow.edges.length, 0);
});

test('remove_edge removes the edge between two nodes and keeps the nodes', async () => {
  const { patch, read } = await setup();
  await patch([{ op: 'remove_edge', source: 'a', target: 'b' }]);
  const flow = await read();
  assert.deepEqual(
    flow.edges.map((e) => [e.source, e.target]),
    [['b', 'c']]
  );
  assert.equal(flow.nodes.length, 3);
});

test('a failing change writes nothing, even when the changes before it applied', async () => {
  const { patch, read, flow, store } = await setup();
  const before = (await store.get('t1', flow.id))!.version;
  const out = await patch([
    { op: 'add_node', node: { id: 'd', label: 'New' } },
    { op: 'update_node', id: 'zz', changes: { label: 'x' } }
  ]);
  assert.match(out, /^Error: .*no node with id "zz"/);
  assert.equal((await read()).nodes.length, 3);
  assert.equal((await store.get('t1', flow.id))!.version, before);
});

test('a duplicate node id, an edge to a missing node and a missing edge are each refused with a plain message', async () => {
  const { patch, read } = await setup();
  assert.match(await patch([{ op: 'add_node', node: { id: 'a', label: 'Again' } }]), /already exists/);
  assert.match(await patch([{ op: 'add_edge', edge: { source: 'a', target: 'nope' } }]), /no node with id "nope"/);
  assert.match(await patch([{ op: 'remove_edge', source: 'c', target: 'a' }]), /no edge from "c" to "a"/);
  assert.equal((await read()).nodes.length, 3);
});
