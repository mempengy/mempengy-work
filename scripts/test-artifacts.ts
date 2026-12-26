import type { StructuredToolInterface } from '@langchain/core/tools';
import assert from 'node:assert';
import { openStores } from '../tests/support/stores';
import { wrapSqliteDatabase } from '../src/main/persistence';
import { saveText } from '../tests/main/save-text';
import { editText } from '../tests/main/edit-text';
import { ArtifactStore } from '../src/main/artifacts';
import { CommentStore } from '../src/main/comments';
import { artifactTools } from '../src/main/agent/tools/artifact-tools';
import { ArtifactSession } from '../src/main/agent/tools/artifact-session';
import { artifactFlowTools } from '../contrib/flow/server/tools';
import { artifactHtmlTools } from '../contrib/html/server/tools';
import { flowLinkMarker, parseFlow, parseFlowLink } from '../contrib/flow/common/flow';
import { docLinkMarker, parseDocLink } from '../src/shared/doc-link';

const { db, threads } = openStores();
const appDb = wrapSqliteDatabase(db);
const thread = await threads.create('/w', 'm', { title: 'x' });
const t2 = await threads.create('/w', 'm', { title: 'y' });
const store = new ArtifactStore(appDb);
assert.equal(await store.get(thread.id), null);
await assert.rejects(() => store.edit(thread.id, undefined, { edits: [{ oldText: 'a', newText: 'b' }] }), /no artifact yet/);

// create / replace-by-title / new title
const brief = await store.create(thread.id, 'Brief', '# Brief\n\nHello world.\nHello again.\n');
assert.equal((await store.list(thread.id)).length, 1);
assert.equal(brief.version, 1);
const a2 = await store.create(thread.id, 'brief', '# Brief\n\nrewritten\n');
assert.equal(a2.id, brief.id, 'same title (any case) replaces');
assert.equal(a2.version, 2);
const plan = await store.create(thread.id, 'Plan', 'steps');
assert.notEqual(plan.id, brief.id);
assert.equal((await store.list(thread.id)).length, 2);
assert.equal((await store.get(thread.id))!.id, plan.id, 'default is the most recently touched');
assert.equal((await store.get(thread.id, brief.id))!.title, 'Brief');

// isolation between tasks
assert.equal(await store.get(t2.id, brief.id), null);
await assert.rejects(() => store.edit(t2.id, brief.id, { edits: [{ oldText: 'x', newText: 'y' }] }), /no artifact #/);
assert.equal((await store.versions(t2.id, brief.id)).length, 0);
assert.equal((await store.list(t2.id)).length, 0);
await store.save(t2.id, brief.id, 'hijack');
assert.ok((await store.get(thread.id, brief.id))!.markdown.includes('rewritten'), 'other task cannot save');

// edit rules, versions
await store.write(thread.id, brief.id, { title: 'Brief', markdown: '# Brief\n\nHello world.\nHello again.\n' });
await editText(store, thread.id, brief.id, [{ oldText: 'world', newText: 'there' }]);
await assert.rejects(() => editText(store, thread.id, brief.id, [{ oldText: 'nope', newText: 'x' }]), /not found/);
await assert.rejects(() => store.edit(thread.id, brief.id, { edits: [{ oldText: 'there', newText: 'x' }] }), /is a document/);
assert.ok((await store.get(thread.id, brief.id))!.markdown.includes('Hello there.'));
assert.equal((await store.versions(thread.id, plan.id)).length, 0, 'versions are per document');
await saveText(store, thread.id, brief.id, '# Renamed\n\nbody');
assert.equal((await store.get(thread.id, brief.id))!.title, 'Renamed');
const versionCount = (await store.versions(thread.id, brief.id)).length;
await saveText(store, thread.id, brief.id, '# Renamed\n\nbody more');
assert.equal((await store.versions(thread.id, brief.id)).length, versionCount, 'further typing adds none');
const oldest = (await store.versions(thread.id, brief.id)).at(-1)!;
const restored = (await store.restore(thread.id, brief.id, oldest.id))!;
assert.ok(restored.version > 1);
assert.equal((await store.restore(thread.id, brief.id, 99999))!.id, brief.id);
for (let i = 0; i < 60; i++) {
  await store.write(thread.id, plan.id, { markdown: `v${i}` });
}

assert.equal((await store.versions(thread.id, plan.id)).length, 50);

// tools
const cs = new CommentStore(appDb);
const tools: Record<string, StructuredToolInterface> = Object.fromEntries(
  [
    ...artifactTools(store, cs),
    ...artifactFlowTools(new ArtifactSession(store, cs, undefined, { resourceThreadId: (id) => id, actorOf: () => 'persona' })),
    ...artifactHtmlTools(new ArtifactSession(store, cs, undefined, { resourceThreadId: (id) => id, actorOf: () => 'persona' }))
  ].map((tool) => [tool.name, tool])
);
const cfg = { configurable: { thread_id: t2.id } };
const createdDocMessage = await tools.artifact_create.invoke({ title: 'One', markdown: '# One\nbody' }, cfg);
assert.match(createdDocMessage, /Created artifact #\d+ "One"/);
assert.match(createdDocMessage, /\[\[doc:\d+\|One\]\]/);
assert.match(await tools.artifact_create.invoke({ title: 'Two', markdown: 'x' }, cfg), /Created/);
assert.match(await tools.artifact_create.invoke({ title: 'two', markdown: 'y' }, cfg), /already exists, so nothing was changed/);
assert.match(await tools.artifact_create.invoke({ title: 'two', markdown: 'y', replace: true }, cfg), /Replaced/);
const artifactLines = await tools.artifact_list.invoke({}, cfg);
assert.equal(artifactLines.split('\n').length, 2);
const one = (await store.list(t2.id)).find((artifact) => artifact.title === 'One')!;
const readOne = await tools.artifact_read.invoke({ artifact_id: one.id }, cfg);
assert.ok(readOne.includes('body'));
const body = (await store.listBlocks(t2.id, one.id)).find((block) => block.text.includes('body'))!;
const replaceBody = async (blockId: string, oldText: string) => ({
  artifact_id: one.id,
  base_revision: (await store.get(t2.id, one.id))!.revision,
  operations: [{ op: 'replace', block_id: blockId, old_text: oldText, new_text: 'done' }]
});
assert.match(await tools.artifact_block.invoke(await replaceBody(body.id, 'body'), cfg), /^Changed 1 block/);
assert.match(
  await tools.artifact_block.invoke({ artifact_id: brief.id, base_revision: 1, operations: [{ op: 'delete', block_id: 'x' }] }, cfg),
  /^Error: There is no artifact #/,
  'a failing tool returns its error to the model'
);
assert.match(await tools.artifact_edit.invoke({ edits: [{ old_text: 'x', new_text: 'y' }] }, cfg), /pass artifact_id/, 'several artifacts need an id');
assert.match(await tools.artifact_read.invoke({}, cfg), /pass artifact_id/);
assert.match(await tools.artifact_block.invoke(await replaceBody(body.id, 'zzz'), cfg), /^Error: old_text was not found/);

// Side-chat tools resolve to the parent's artifacts and comments without copying them.
const side = await threads.clone(thread.id, { title: 'Side chat' });
await threads.markSideChat(side.id, { type: 'doc', label: 'Brief', quote: 'Hello' });
const sideParentId = await threads.resourceThreadId(side.id);
const sideResourceOf = (id: string) => (id === side.id ? sideParentId : id);
const sideTools: Record<string, StructuredToolInterface> = Object.fromEntries(
  [
    ...artifactTools(store, cs, { resourceThreadId: sideResourceOf }),
    ...artifactFlowTools(new ArtifactSession(store, cs, undefined, { resourceThreadId: sideResourceOf, actorOf: () => 'persona' })),
    ...artifactHtmlTools(new ArtifactSession(store, cs, undefined, { resourceThreadId: sideResourceOf, actorOf: () => 'persona' }))
  ].map((tool) => [tool.name, tool])
);
const sideCfg = { configurable: { thread_id: side.id } };
assert.equal(await threads.resourceThreadId(side.id), thread.id);
assert.match(await sideTools.artifact_list.invoke({}, sideCfg), new RegExp(`#${brief.id} \\[doc\\]`));
const sideRead = await sideTools.artifact_read.invoke({ artifact_id: brief.id }, sideCfg);
assert.ok(sideRead.includes('Brief'));
assert.match(await sideTools.artifact_create.invoke({ title: 'From side chat', markdown: '# From side chat\n\nShared.' }, sideCfg), /Created artifact/);
assert.ok((await store.list(thread.id)).some((artifact) => artifact.title === 'From side chat'));
assert.equal((await store.list(side.id)).length, 0, 'side chat creates into the parent artifact collection');
assert.match(await sideTools.artifact_comment_add.invoke({ artifact_id: brief.id, quote: 'Hello world', text: 'Side-chat comment' }, sideCfg), /Added comment/);
assert.equal((await cs.list(thread.id, brief.id)).length, 1, 'side-chat comments are attached to the shared parent artifact');
assert.equal((await cs.list(side.id)).length, 0);

await threads.delete(thread.id);
assert.equal((await store.list(thread.id)).length, 0);

// flow artifacts: create, update preserving positions, validation, and link syntax
const t3 = await threads.create('/w', 'm', { title: 'flows' });
const cfg3 = { configurable: { thread_id: t3.id } };
const fMsg = await tools.flow_create.invoke(
  {
    title: 'Auth Flow',
    direction: 'LR',
    nodes: [
      { id: 'a', label: 'Start', type: 'input' },
      { id: 'b', label: 'Verify', type: 'default' }
    ],
    edges: [{ source: 'a', target: 'b', label: 'token' }]
  },
  cfg3
);
assert.match(fMsg, /Created flow artifact #\d+ "Auth Flow"/);
assert.match(fMsg, /\[\[flow:\d+\|Auth Flow\]\]/);
const fRow = (await store.list(t3.id)).find((artifact) => artifact.kind === 'flow')!;
assert.equal(fRow.kind, 'flow');
assert.equal(fRow.pending, 0);
assert.deepEqual(parseFlowLink(flowLinkMarker(fRow.id, fRow.title)), { id: fRow.id, title: 'Auth Flow' });
assert.deepEqual(parseFlowLink(`\\[[flow:${fRow.id}\\|Auth Flow\\]]`), { id: fRow.id, title: 'Auth Flow' });
assert.deepEqual(parseDocLink(docLinkMarker(one.id, one.title)), { id: one.id, title: 'One' });
assert.deepEqual(parseDocLink(`\\[[doc:${one.id}\\|One\\]]`), { id: one.id, title: 'One' });
const moved = parseFlow((await store.get(t3.id, fRow.id))!.markdown);
moved.nodes[0].x = 123;
moved.nodes[0].y = 45;
await store.save(t3.id, fRow.id, JSON.stringify(moved));
await tools.flow_update.invoke(
  {
    artifact_id: fRow.id,
    nodes: [
      { id: 'a', label: 'Start Here', type: 'input' },
      { id: 'b', label: 'Verify' },
      { id: 'c', label: 'Done', type: 'output' }
    ],
    edges: [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'c' }
    ]
  },
  cfg3
);
const updated = parseFlow((await store.get(t3.id, fRow.id))!.markdown);
assert.equal(updated.nodes.find((node) => node.id === 'a')!.x, 123, 'matching node keeps x');
assert.equal(updated.nodes.find((node) => node.id === 'a')!.y, 45, 'matching node keeps y');
assert.equal(updated.nodes.find((node) => node.id === 'a')!.label, 'Start Here');
assert.equal(updated.nodes.find((node) => node.id === 'c')!.x, undefined, 'new node gets auto-laid out');
assert.match(
  await tools.flow_create.invoke(
    {
      title: 'Bad',
      nodes: [{ id: 'a', label: 'A' }],
      edges: [{ source: 'a', target: 'missing' }]
    },
    cfg3
  ),
  /^Error: Edge at index 0 references unknown target node "missing"/
);
// Same title with different kind creates a separate artifact instead of overwriting
const sameTitleDoc = await store.create(t3.id, 'Auth Flow', '# Auth Flow\n\ndoc body', { kind: 'doc' });
assert.notEqual(sameTitleDoc.id, fRow.id, 'doc with same title does not overwrite flow');
assert.equal(sameTitleDoc.kind, 'doc');
assert.equal((await store.get(t3.id, fRow.id))!.kind, 'flow', 'existing flow stays untouched');
assert.equal((await store.list(t3.id)).length, 2);
// Same title and same kind replaces
const replacedFlow = await store.create(t3.id, 'auth flow', (await store.get(t3.id, fRow.id))!.markdown, { kind: 'flow' });
assert.equal(replacedFlow.id, fRow.id, 'same title + same kind replaces');
assert.equal((await store.list(t3.id)).length, 2);
await threads.delete(t3.id);

console.log('artifacts: all checks passed');

// authorship: who an artifact is by, who last changed it, and when
{
  const t3 = await threads.create('/w', 'm', { title: 'z' });
  const member = 'agent:m1' as const;
  store.people = {
    nameOf: (actor) => {
      if (actor === member) {
        return 'Budget analyst';
      }

      return actor === 'persona' ? 'Pengy' : undefined;
    },
    find: (_t, name) => {
      if (name.toLowerCase() === 'budget analyst') {
        return member;
      }

      return name === 'Pengy' ? 'persona' : undefined;
    },
    names: () => ['Pengy', 'Budget analyst']
  };
  const made = await store.create(t3.id, 'Costs', '# Costs\n\nbody', { kind: 'doc', actor: member });
  assert.equal(made.author, member);
  assert.equal(made.authorName, 'Budget analyst');
  assert.equal(made.editor, member);
  assert.ok(made.createdAt);
  const edited = await store.write(t3.id, made.id, { markdown: '# Costs\n\nmore' });
  assert.equal(edited.author, member, 'a later write keeps the author');
  assert.equal(edited.editor, 'persona');
  assert.equal(edited.createdAt, made.createdAt);
  assert.equal((await saveText(store, t3.id, made.id, '# Costs\n\nmine'))!.editor, 'user');
  const renamed = await store.rename(t3.id, made.id, 'Spend', { actor: member });
  assert.equal(renamed.editor, member);
  assert.equal(renamed.actor, 'user', 'a rename leaves who wrote the text');
  assert.equal(renamed.author, member);

  const tool: Record<string, StructuredToolInterface> = Object.fromEntries(
    [
      ...artifactTools(store, cs),
      ...artifactFlowTools(new ArtifactSession(store, cs, undefined, { resourceThreadId: (id) => id, actorOf: () => 'persona' })),
      ...artifactHtmlTools(new ArtifactSession(store, cs, undefined, { resourceThreadId: (id) => id, actorOf: () => 'persona' }))
    ].map((tool) => [tool.name, tool])
  );
  const c3 = { configurable: { thread_id: t3.id } };
  const of = async (title: string) => (await store.list(t3.id)).find((artifact) => artifact.title === title)!;
  await tool.artifact_create.invoke({ title: 'Theirs', markdown: 'x', author: 'user' }, c3);
  assert.equal((await of('Theirs')).author, 'user');
  assert.equal((await of('Theirs')).editor, 'persona');
  await tool.flow_create.invoke({ title: 'Path', nodes: [{ id: 'a', label: 'A' }], edges: [], author: 'Budget Analyst' }, c3);
  assert.equal((await of('Path')).author, member);
  assert.match(
    await tool.artifact_create.invoke({ title: 'Nope', markdown: 'x', author: 'Ghost' }, c3),
    /no one called "Ghost".*"user", "Pengy", "Budget analyst"/
  );
  assert.ok(!(await of('Nope')), 'nothing is made for an unknown author');
  await tool.artifact_create.invoke({ title: 'Theirs', markdown: 'y', replace: true }, c3);
  assert.equal((await of('Theirs')).author, 'user', 'a replaced artifact keeps its author');
  await store.create(t3.id, 'Empty', '', { kind: 'doc', actor: 'user' });
  await tool.artifact_create.invoke({ title: 'Empty', markdown: 'filled' }, c3);
  assert.equal((await of('Empty')).author, 'persona', 'filling an empty one takes the author from the call');
  assert.match(await tool.artifact_list.invoke({}, c3), /"Path" \(version 1, by Budget analyst\)/);

  // the Office editor saves after merging the agent's change: that is not the user's edit
  const file = await store.createFile(t3.id, 'Sheet', { format: 'xlsx', bytes: new Uint8Array([1]), markdown: 'one' });
  await store.saveBytes(t3.id, file.id, { bytes: new Uint8Array([2]), markdown: 'two', byUser: false });
  const after = (await store.get(t3.id, file.id))!;
  assert.equal(after.editor, 'persona');
  assert.equal(after.actor, 'persona');
  assert.equal(after.markdown, 'two');
  assert.equal(after.updatedAt, file.updatedAt);
  assert.equal((await store.versions(t3.id, file.id)).length, 0);
  await store.saveBytes(t3.id, file.id, { bytes: new Uint8Array([3]), markdown: 'three' });
  assert.equal((await store.get(t3.id, file.id))!.editor, 'user');
  assert.equal((await store.get(t3.id, file.id))!.author, 'persona');
  console.log('authorship ok');
}
