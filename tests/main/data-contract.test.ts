// What the data operations promise, run once on the database implementation and once on a client that reaches it over the encoded
// interface.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabaseData, createDatabaseFiles } from '@mempengy/core/data/database';
import { DataRequestError } from '@mempengy/core/data/errors';
import { createLoopbackData, createLoopbackNotices } from '@mempengy/core/data/loopback';
import { CORE_OPERATIONS } from '@mempengy/core/data/operations';
import type { ChatChange, ChatNotices, CoreData, NewChat } from '@mempengy/core/data/types';
import { NO_BLOCK } from '@mempengy/shared/block-ids';
import { currentOwnerId, runAsOwner } from '@mempengy/core/ownership';
import { openAppDatabase, type AppDb } from '@mempengy/core/domains';
import { storageRegistry } from '@mempengy/core/storage';
import { LeaseLostError, runWithLease } from '@mempengy/core/run-lease-context';
import { RunLeases } from '@mempengy/core/run-leases';
import { startControlPlane } from '../support/control-plane';
import { openTestDb } from '../support/db-fixture';
import { databaseFor } from '../support/postgres';
import { artifactsOn } from '../support/stores';
import { throughContainers } from '../support/through-containers';

type Connection = CoreData & { notices: ChatNotices };

const filesOn = (db: AppDb) =>
  createDatabaseFiles(db, {
    artifacts: storageRegistry.createLazyBlobStore('memory:'),
    attachments: storageRegistry.createLazyBlobStore('memory:')
  });

/** A new, empty database with the data operations reached one way. */
type Connect = () => Promise<{ appDb: AppDb; kept: Connection }>;

const connections: Record<string, Connect> = {
  database: async () => {
    const appDb = await openDatabase();
    const database = { ...createDatabaseData(appDb), ...filesOn(appDb) };

    return { appDb, kept: { ...database, notices: database.threads } };
  },
  loopback: async () => {
    const appDb = await openDatabase();
    const database = { ...createDatabaseData(appDb), ...filesOn(appDb) };

    return { appDb, kept: { ...createLoopbackData(CORE_OPERATIONS, database), notices: createLoopbackNotices(database.threads) } };
  },
  container: async () => {
    const plane = await startControlPlane('contract');
    const kept = throughContainers(plane)(CORE_OPERATIONS, plane.core, currentOwnerId);

    return { appDb: plane.appDb, kept: { ...kept, notices: createLoopbackNotices(plane.stores.threads) } };
  }
};

const fork = { title: 'Fork', titleSource: 'user' as const, parentId: null };
const critic = 'agent:m1' as const;
const legal = 'agent:m2' as const;
const call = { threadId: 'alices-chat', provider: 'p', model: 'm', input: 10, output: 2, cacheRead: 4, cacheWrite: 1, reported: true };

const postgres = databaseFor('contract');

/** An empty database: SQLite in memory, or PostgreSQL with row security behind the query rule when one is configured. */
async function openDatabase(): Promise<AppDb> {
  if (!postgres) {
    return openTestDb().appDb;
  }

  await storageRegistry.clearDatabase(postgres);
  const appDb = await openAppDatabase(await storageRegistry.openDatabase(postgres));
  opened.push(appDb);

  return appDb;
}

const opened: AppDb[] = [];
afterEach(async () => {
  for (const appDb of opened.splice(0)) {
    await appDb.destroy();
  }
});

/** Alice's and Bob's chats, each with a document. */
async function setUp(connect: Connect) {
  const { appDb, kept } = await connect();
  const artifacts = artifactsOn(appDb);
  const documentOf = async (ownerId: string) => {
    const chat = `${ownerId}s-chat`;

    return runAsOwner(ownerId, async () => {
      await appDb.insertInto('threads').values({ id: chat, title: 'T', model: 'm', mode: 'work', created_at: 1, updated_at: 1 }).execute();

      return artifacts.create(chat, 'Brief', '# Pricing\n\nTen.\n');
    });
  };

  const alices = await documentOf('alice');
  const bobs = await documentOf('bob');

  return { kept, leases: new RunLeases(appDb, { holderId: 'here' }), alices, bobs };
}

const asAlice = <Result>(work: () => Promise<Result>) => runAsOwner('alice', work);
const asBob = <Result>(work: () => Promise<Result>) => runAsOwner('bob', work);

for (const [name, connect] of Object.entries(connections)) {
  test(`${name}: usage is added up for its owner alone, and reading it again gives the same`, async () => {
    const { kept } = await setUp(connect);
    await asAlice(() => kept.usage.record(call));
    await asAlice(() => kept.usage.record({ ...call, threadId: null }));
    const [model] = await asAlice(() => kept.usage.byModel('alices-chat'));
    assert.deepEqual(model, { provider: 'p', model: 'm', input: 6, cached: 4, output: 2, calls: 1, unreported: 0 });
    assert.deepEqual(await asAlice(() => kept.usage.byModel('alices-chat')), [model]);
    const report = await asAlice(() => kept.usage.daily(1, { timeZone: 'UTC' }));
    assert.equal(report.days[0].calls, 2);
    assert.equal(await asAlice(() => kept.usage.spentBy(['alices-chat'], 0)), 8);

    assert.deepEqual(await asBob(() => kept.usage.byModel('alices-chat')), []);
    assert.equal(await asBob(() => kept.usage.spentBy(['alices-chat'], 0)), 0);
    const bobsReport = await asBob(() => kept.usage.daily(1, { timeZone: 'UTC' }));
    assert.equal(bobsReport.days[0].calls, 0);
  });

  test(`${name}: a part is one holder's, and goes to the next in line when released`, async () => {
    const { kept, alices } = await setUp(connect);
    const request = { artifactId: alices.id, part: 'page', blockId: NO_BLOCK, actor: critic, ttlMs: 60_000 };
    const taken = await asAlice(() => kept.claims.claim(request, []));
    assert.equal(taken.isTaken, true);
    const refused = await asAlice(() => kept.claims.claim({ ...request, actor: legal }, []));
    assert.equal(!refused.isTaken && refused.heldBy.actor, critic);

    const wait = { artifactId: alices.id, part: 'page', blockId: NO_BLOCK, actor: legal };
    assert.equal(await asAlice(() => kept.claims.joinLine(wait, critic, [])), 'joined');
    assert.equal(await asAlice(() => kept.claims.joinLine({ ...wait, actor: critic }, legal, [])), 'wouldDeadlock');
    assert.deepEqual(await asAlice(() => kept.claims.holdersAhead(legal, [])), [critic]);
    assert.deepEqual(await asAlice(() => kept.claims.release({ artifactId: alices.id, part: 'page', actor: critic }, [])), [{ wait, isGone: false }]);
    const held = await asAlice(() => kept.claims.list(alices.id));
    assert.deepEqual(
      held.map((claim) => claim.actor),
      [legal]
    );
    assert.deepEqual(await asAlice(() => kept.claims.lapsingHolders(600_000)), [legal]);
    assert.deepEqual(await asAlice(() => kept.claims.lapsingHolders(0)), []);
  });

  test(`${name}: another user sees no claim and changes none`, async () => {
    const { kept, alices, bobs } = await setUp(connect);
    const request = { artifactId: alices.id, part: 'page', blockId: NO_BLOCK, actor: critic, ttlMs: 60_000 };
    await asAlice(() => kept.claims.claim(request, []));
    await asAlice(() => kept.claims.joinLine({ artifactId: alices.id, part: 'page', blockId: NO_BLOCK, actor: legal }, critic, []));

    assert.deepEqual(await asBob(() => kept.claims.list(alices.id)), []);
    assert.deepEqual(await asBob(() => kept.claims.lapsingHolders(600_000)), []);
    assert.deepEqual(await asBob(() => kept.claims.waitsOf(legal)), []);
    assert.deepEqual(await asBob(() => kept.claims.renew(critic, alices.id)), []);
    assert.deepEqual(await asBob(() => kept.claims.releaseAll(critic, [])), []);
    assert.equal(await asBob(() => kept.claims.leaveLine(legal)), false);
    await assert.rejects(
      asBob(() => kept.claims.claim({ ...request, part: 'heading:Pricing' }, [])),
      /no artifact/
    );
    await assert.rejects(
      asBob(() => kept.claims.joinLine({ artifactId: alices.id, part: 'page', blockId: NO_BLOCK, actor: critic }, legal, [])),
      /no artifact/
    );
    const own = await asBob(() => kept.claims.claim({ ...request, artifactId: bobs.id }, []));
    assert.equal(own.isTaken, true);

    const claimsLeft = await asAlice(() => kept.claims.list(alices.id));
    const waitsLeft = await asAlice(() => kept.claims.waitsOf(legal));
    assert.deepEqual([claimsLeft.length, waitsLeft.length], [1, 1]);
  });
}

for (const [name, connect] of Object.entries(connections)) {
  test(`${name}: a comment thread is anchored, answered and resolved, and stays with its owner`, async () => {
    const { kept, alices } = await setUp(connect);
    const comment = await asAlice(() => kept.comments.add('alices-chat', alices.id, { quote: 'Ten.', body: ' Why? ', author: 'user' }));
    assert.deepEqual([comment.body, comment.quote, comment.anchor?.prefix], ['Why?', 'Ten.', 'pricing']);
    await asAlice(() => kept.comments.reply('alices-chat', comment.id, 'Because.', 'persona'));
    await assert.rejects(asAlice(() => kept.comments.resolveByAgent('alices-chat', comment.id)));
    await asAlice(() => kept.comments.resolve('alices-chat', comment.id, true));
    const thread = await asAlice(() => kept.comments.list('alices-chat', alices.id));
    assert.deepEqual(
      thread.map((entry) => [entry.body, entry.resolved, entry.parentId]),
      [
        ['Why?', true, null],
        ['Because.', false, comment.id]
      ]
    );
    assert.deepEqual(await asAlice(() => kept.comments.list('alices-chat', alices.id)), thread);

    assert.deepEqual(await asBob(() => kept.comments.list('alices-chat')), []);
    await assert.rejects(asBob(() => kept.comments.reply('alices-chat', comment.id, 'Mine now.', 'user')));
    await assert.rejects(asBob(() => kept.comments.resolve('alices-chat', comment.id, false)));
    await assert.rejects(asBob(() => kept.comments.move('alices-chat', comment.id, 'Ten.')));
    await asBob(() => kept.comments.setPin('alices-chat', comment.id, { page: 1 }));
    await asBob(() => kept.comments.delete('alices-chat', comment.id));
    await assert.rejects(asBob(() => kept.threads.fork('alices-chat', fork)));
    assert.deepEqual(await asAlice(() => kept.comments.list('alices-chat', alices.id)), thread);

    await asAlice(() => kept.comments.delete('alices-chat', comment.id));
    assert.deepEqual(await asAlice(() => kept.comments.list('alices-chat')), []);
  });
}

const userItem = (text: string) => ({ kind: 'user' as const, json: JSON.stringify({ text, checkpointId: null }), at: 1 });

for (const [name, connect] of Object.entries(connections)) {
  test(`${name}: a transcript is read back, copied and cut for its owner alone`, async () => {
    const { kept } = await setUp(connect);
    const first = await asAlice(() => kept.transcripts.append('alices-chat', userItem('rename the harbour')));
    await asAlice(() => kept.transcripts.append('alices-chat', { kind: 'event', json: '{"type":"token","ns":[],"text":"Done"}', at: 2 }));
    await asAlice(() => kept.transcripts.setTurnTrees(first, { start: 'tree-1' }));
    assert.deepEqual(await asAlice(() => kept.transcripts.turnOf(first)), { start: 'tree-1', end: null });
    const items = await asAlice(() => kept.transcripts.load('alices-chat'));
    assert.deepEqual(
      items.map((item) => item.kind),
      ['user', 'event']
    );
    assert.deepEqual(await asAlice(() => kept.transcripts.load('alices-chat')), items);

    assert.deepEqual(await asBob(() => kept.transcripts.load('alices-chat')), []);
    assert.equal(await asBob(() => kept.transcripts.turnOf(first)), null);
    assert.equal(await asBob(() => kept.transcripts.userRow('alices-chat', 0)), null);
    assert.equal(await asBob(() => kept.transcripts.has('alices-chat', 'harbour')), false);
    assert.deepEqual(await asBob(() => kept.transcripts.search('harbour', 5)), []);
    await assert.rejects(
      asBob(() => kept.transcripts.append('alices-chat', userItem('mine now'))),
      /Chat not found/
    );
    await assert.rejects(asBob(() => kept.threads.fork('alices-chat', fork)));
    await assert.rejects(asBob(() => kept.threads.fork('bobs-chat', { ...fork, parentId: 'alices-chat' })));
    await asBob(() => kept.transcripts.rename('alices-chat', [['harbour', 'port']]));
    await asBob(() => kept.transcripts.setTurnTrees(first, { start: 'other' }));
    await assert.rejects(asBob(() => kept.threads.rewind('alices-chat', { itemId: first, upToCheckpointId: null })));
    assert.deepEqual(await asBob(() => kept.transcripts.load('bobs-chat')), []);
    assert.deepEqual(await asAlice(() => kept.transcripts.load('alices-chat')), items);
    const hits = await asAlice(() => kept.transcripts.search('harbour', 5));
    assert.equal(hits.length, 1);

    await asAlice(() => kept.threads.rewind('alices-chat', { itemId: first, upToCheckpointId: null }));
    assert.deepEqual(await asAlice(() => kept.transcripts.load('alices-chat')), []);
  });

  // A chat's lease fences the old design's runs. A container is fenced by its own (container-leases and the control-plane tests).
  if (name !== 'container') {
    test(`${name}: a run whose chat was taken over writes nothing more`, async () => {
      const { kept, leases } = await setUp(connect);
      const epoch = await asAlice(() => leases.acquire('alices-chat'));
      const run = <Result>(work: () => Promise<Result>) => asAlice(() => runWithLease({ threadId: 'alices-chat', epoch }, work));
      await run(() => kept.transcripts.append('alices-chat', userItem('first')));
      await asAlice(() => leases.acquire('alices-chat'));
      await assert.rejects(
        run(() => kept.transcripts.append('alices-chat', userItem('late'))),
        LeaseLostError
      );
      const items = await asAlice(() => kept.transcripts.load('alices-chat'));
      assert.equal(items.length, 1);
    });
  }
}

test('arguments of the wrong shape or size do not reach the data', async () => {
  const { kept } = await setUp(connections.loopback);
  await assert.rejects(
    asAlice(() => kept.usage.record({ ...call, input: -1 })),
    DataRequestError
  );
  await assert.rejects(
    asAlice(() => kept.usage.record({ ...call, extra: 1 } as never)),
    DataRequestError
  );
  await assert.rejects(
    asAlice(() => kept.usage.spentBy(Array.from({ length: 1001 }, String), 0)),
    DataRequestError
  );
  await assert.rejects(
    asAlice(() => kept.claims.holdersAhead('x'.repeat(201) as never, [])),
    DataRequestError
  );
  await assert.rejects(
    asAlice(() => kept.claims.list('1' as never)),
    DataRequestError
  );
});

for (const [name, connect] of Object.entries(connections)) {
  test(`${name}: workspaces and projects are their owner's alone`, async () => {
    const { kept } = await setUp(connect);
    await asAlice(() => kept.projects.seed());
    const workspace = await asAlice(() => kept.projects.createWorkspace('Harbour'));
    const made = { workspaceId: workspace.id, name: 'Pier', instructions: '', folderPath: null, mode: 'work' as const, extraFolders: [] };
    const project = await asAlice(() => kept.projects.createProject(made));
    assert.deepEqual(await asAlice(() => kept.projects.get(project.id)), await asAlice(() => kept.projects.get(project.id)));

    await asBob(() => kept.projects.seed());
    const bobsTree = await asBob(() => kept.projects.tree());
    assert.equal(bobsTree.projects.length, 0);
    assert.equal(await asBob(() => kept.projects.get(project.id)), null);
    await assert.rejects(asBob(() => kept.projects.createProject(made)));
    await assert.rejects(asBob(() => kept.projects.updateProject(project.id, { name: 'Mine' })));
    await assert.rejects(asBob(() => kept.projects.renameWorkspace(workspace.id, 'Mine')));
    await assert.rejects(asBob(() => kept.projects.updateProject(project.id, { workspaceId: bobsTree.workspaces[0]!.id })));
    await asBob(() => kept.projects.deleteProject(project.id));
    await asBob(() => kept.projects.allowCommand('alices-chat', 'rm'));
    const placed = await asBob(() => kept.projects.placeOf('alices-chat'));
    assert.equal(placed.chat, null);

    const after = await asAlice(() => kept.projects.get(project.id));
    assert.deepEqual(after, project);

    await asAlice(() => kept.projects.updateProject(project.id, { allowedCommands: ['ls', 'ls '] }));
    const updated = await asAlice(() => kept.projects.get(project.id));
    assert.deepEqual(updated?.allowedCommands, ['ls']);
    assert.deepEqual(await asAlice(() => kept.projects.deleteWorkspace(workspace.id)), [project.id]);
  });
}

const newChat: NewChat = {
  title: 'New',
  titleSource: 'default',
  workspace: null,
  model: 'm',
  projectId: null,
  parentId: null,
  workspaceId: null,
  mode: 'work',
  permission: null,
  sandbox: null
};

for (const [name, connect] of Object.entries(connections)) {
  test(`${name}: a chat is made, set up and told of, and stays with its owner`, async () => {
    const { kept } = await setUp(connect);
    const changes: ChatChange[] = [];
    kept.notices.subscribe((change) => changes.push(change));
    const chat = await asAlice(() => kept.threads.create(newChat));
    assert.equal(chat.ownerId, 'alice');
    await asAlice(() => kept.threads.setPlan(chat.id, true));
    await asAlice(() => kept.threads.setMode(chat.id, 'huddle', true));
    const queue = { items: [{ id: 'q1', text: 'x'.repeat(2_000_000), attachments: [] }], paused: true };
    await asAlice(() => kept.threads.setQueue(chat.id, queue));
    await asAlice(() => kept.threads.setUsage(chat.id, { input: 3, limit: 10 }));
    assert.deepEqual(await asAlice(() => kept.threads.meta(chat.id)), { queue, usage: { input: 3, limit: 10 } });
    assert.deepEqual(
      changes.map((change) => [change.id, change.chat?.plan, change.chat?.modes]),
      [
        [chat.id, false, []],
        [chat.id, true, []],
        [chat.id, true, ['huddle']]
      ]
    );

    assert.equal(await asBob(() => kept.threads.get(chat.id)), null);
    const bobsList = await asBob(() => kept.threads.list());
    assert.deepEqual(
      bobsList.map((listed) => listed.id),
      ['bobs-chat']
    );
    assert.equal(await asBob(() => kept.threads.rename(chat.id, 'Mine')), null);
    assert.equal(await asBob(() => kept.threads.setPlan(chat.id, false)), null);
    await asBob(() => kept.threads.delete(chat.id));
    const attempts: (() => Promise<unknown>)[] = [
      () => kept.threads.setQueue(chat.id, queue),
      () => kept.threads.setUsage(chat.id, null),
      () => kept.threads.setMode(chat.id, 'other', true),
      () => kept.threads.fork(chat.id, fork),
      () => kept.threads.rewind(chat.id, { itemId: 0, upToCheckpointId: null }),
      () => kept.threads.create({ ...newChat, parentId: chat.id })
    ];
    for (const refused of attempts) {
      await assert.rejects(asBob(refused), /Chat not found|conversation/i);
    }

    const project = await asAlice(async () => {
      const workspace = await kept.projects.createWorkspace('W');

      return kept.projects.createProject({ workspaceId: workspace.id, name: 'P', instructions: '', folderPath: null, mode: 'work', extraFolders: [] });
    });
    const moved = await asAlice(() => kept.threads.move(chat.id, project.id));
    assert.equal(moved?.workspaceId, project.workspaceId);
    // Naming another user's project gives nothing of it away: the chat takes nothing from it.
    const bobsMove = await asBob(() => kept.threads.move('bobs-chat', project.id));
    assert.equal(bobsMove?.workspaceId, null);

    await asAlice(() => kept.threads.delete(chat.id));
    assert.deepEqual(changes.at(-1), { id: chat.id, chat: null });
  });

  test(`${name}: a message is saved with the name and the time it gives its chat`, async () => {
    const { kept } = await setUp(connect);
    const chat = await asAlice(() => kept.threads.create(newChat));
    const titles: (string | undefined)[] = [];
    kept.notices.subscribe((change) => titles.push(change.chat?.title));
    await asAlice(() => kept.transcripts.append(chat.id, { ...userItem('first'), isActivity: true, provisionalTitle: 'First' }));
    await asAlice(() => kept.transcripts.append(chat.id, { ...userItem('second'), isActivity: true, provisionalTitle: 'Second' }));
    const saved = await asAlice(() => kept.threads.get(chat.id));
    assert.equal(saved?.title, 'First');
    assert.ok(saved.updatedAt >= chat.updatedAt);
    assert.deepEqual(titles, ['First']);
    assert.equal(await asAlice(() => kept.threads.canRetitle(chat.id)), true);
  });

  test(`${name}: nobody comments on another's document, or copies comments into another's chat`, async () => {
    const { kept, alices, bobs } = await setUp(connect);
    const comment = { quote: 'Ten.', body: 'Why?', author: 'user' as const };
    for (const [chat, document] of [
      ['alices-chat', alices.id],
      ['bobs-chat', alices.id]
    ] as const) {
      await assert.rejects(
        asBob(() => kept.comments.add(chat, document, comment)),
        /no artifact/
      );
    }

    await asBob(() => kept.comments.add('bobs-chat', bobs.id, comment));
    await assert.rejects(asBob(() => kept.threads.fork('bobs-chat', { ...fork, parentId: 'alices-chat', hasDocuments: true })));
    assert.deepEqual(await asAlice(() => kept.comments.list('alices-chat')), []);
  });
}

for (const [name, connect] of Object.entries(connections)) {
  test(`${name}: an artifact is saved only from the state it was read in, and is its owner's alone`, async () => {
    const { kept, alices } = await setUp(connect);
    const read = await asAlice(() => kept.artifacts.read('alices-chat', alices.id));
    assert.ok(read);
    const base = { version: read.artifact.version, revision: read.artifact.revision, fileKey: read.fileKey };
    const change = { set: { title: 'New name', revision: base.revision + 1 }, isSnapshot: true };
    const saved = await asAlice(() => kept.artifacts.save('alices-chat', alices.id, base, change));
    assert.equal(saved.isSaved && saved.artifact.artifact.title, 'New name');
    assert.deepEqual(await asAlice(() => kept.artifacts.save('alices-chat', alices.id, base, change)), { isSaved: false });
    const versions = await asAlice(() => kept.artifacts.versions('alices-chat', alices.id));
    assert.equal(versions.length, 1);

    assert.equal(await asBob(() => kept.artifacts.read('alices-chat', alices.id)), null);
    assert.deepEqual(await asBob(() => kept.artifacts.list('alices-chat')), []);
    assert.deepEqual(await asBob(() => kept.artifacts.save('alices-chat', alices.id, { ...base, revision: base.revision + 1 }, change)), {
      isSaved: false
    });
    const born = { updatedAt: 1, editor: 'persona' as const, editorName: null, actor: 'persona' as const, author: 'persona' as const, authorName: null };
    await assert.rejects(asBob(() => kept.artifacts.create('alices-chat', { ...born, title: 'Mine', kind: 'doc', markdown: '', blocks: [] })));
    await assert.rejects(asBob(() => kept.threads.fork('alices-chat', { ...fork, hasDocuments: true })));
    await asBob(() => kept.artifacts.remove('alices-chat', alices.id));
    const left = await asAlice(() => kept.artifacts.list('alices-chat'));
    assert.equal(left.length, 1);
  });

  test(`${name}: a file and an attachment come back byte for byte`, async () => {
    const { kept } = await setUp(connect);
    const bytes = Uint8Array.from([80, 75, 3, 4, 0, 255]);
    const born = { updatedAt: 1, editor: 'persona' as const, editorName: null, actor: 'persona' as const, author: 'persona' as const, authorName: null };
    const file = { bytes, filename: 'Deck.pptx', contentType: 'application/octet-stream' };
    const made = await asAlice(() =>
      kept.artifacts.create('alices-chat', { ...born, title: 'Deck', kind: 'file', format: 'pptx', markdown: 'Slides', blocks: [], file })
    );
    const read = await asAlice(() => kept.artifacts.bytes('alices-chat', made.artifact.id));
    assert.deepEqual([...(read ?? [])], [...bytes]);

    const id = await asAlice(() => kept.attachments.add('notes.txt', 'text/plain', bytes));
    const meta = await asAlice(() => kept.attachments.meta(id));
    assert.deepEqual([meta?.name, meta?.mime, meta?.size], ['notes.txt', 'text/plain', bytes.length]);
    const attached = await asAlice(() => kept.attachments.bytes(id));
    assert.deepEqual([...(attached ?? [])], [...bytes]);
    await asAlice(() => kept.attachments.remove(id));
    assert.equal(await asAlice(() => kept.attachments.meta(id)), null);
  });
}

const bytesOf = (value: unknown) => new Uint8Array(Buffer.from(JSON.stringify(value)));
const checkpointHolding = (id: string, holds: string[], parent: string | null = null) => ({
  ns: '',
  id,
  parent,
  checkpoint: bytesOf({ id }),
  metadata: bytesOf({}),
  holds
});

for (const [name, connect] of Object.entries(connections)) {
  test(`${name}: a checkpoint is saved only with all its messages, and what no checkpoint holds is dropped`, async () => {
    const { kept } = await setUp(connect);
    const first = { hash: 'first', message: bytesOf('one') };
    const second = { hash: 'second', message: bytesOf('two') };
    assert.deepEqual(await asAlice(() => kept.checkpoints.save('alices-chat', checkpointHolding('1', ['first']), [first])), { missing: [] });
    const incomplete = await asAlice(() => kept.checkpoints.save('alices-chat', checkpointHolding('2', ['first', 'second'], '1'), []));
    assert.deepEqual(incomplete, { missing: ['second'] });
    const unsaved = await asAlice(() => kept.checkpoints.load('alices-chat'));
    assert.deepEqual([unsaved.checkpoints.length, unsaved.messages.length], [1, 1]);
    await asAlice(() => kept.checkpoints.save('alices-chat', checkpointHolding('2', ['first', 'second'], '1'), [second]));

    const forked = await asAlice(() => kept.threads.fork('alices-chat', { ...fork, upToCheckpointId: '1' }));
    const copy = await asAlice(() => kept.checkpoints.load(forked.chat.id));
    assert.deepEqual([copy.checkpoints.map((row) => row.id), copy.messages.map((message) => message.hash)], [['1'], ['first']]);
    await asAlice(() => kept.threads.rewind('alices-chat', { itemId: 0, upToCheckpointId: '1' }));
    const cut = await asAlice(() => kept.checkpoints.load('alices-chat'));
    assert.deepEqual(
      cut.checkpoints.map((row) => row.id),
      ['1']
    );
    assert.deepEqual(
      cut.messages.map((message) => message.hash),
      ['first']
    );
    await asAlice(() => kept.checkpoints.delete('alices-chat'));
    assert.deepEqual(await asAlice(() => kept.checkpoints.load('alices-chat')), { checkpoints: [], writes: [], messages: [] });
  });

  test(`${name}: another user reads and changes no saved state`, async () => {
    const { kept } = await setUp(connect);
    const message = { hash: 'first', message: bytesOf('one') };
    await asAlice(() => kept.checkpoints.save('alices-chat', checkpointHolding('1', ['first']), [message]));

    assert.deepEqual(await asBob(() => kept.checkpoints.load('alices-chat')), { checkpoints: [], writes: [], messages: [] });
    await assert.rejects(asBob(() => kept.checkpoints.save('alices-chat', checkpointHolding('2', []), [])));
    assert.deepEqual(await asBob(() => kept.checkpoints.head('alices-chat')), { latest: null, checkpoints: 0, writes: 0 });
    await assert.rejects(asBob(() => kept.threads.fork('alices-chat', fork)));
    await assert.rejects(asBob(() => kept.threads.rewind('alices-chat', { itemId: 0, upToCheckpointId: null })));
    await assert.rejects(asBob(() => kept.checkpoints.delete('alices-chat')));
    const left = await asAlice(() => kept.checkpoints.load('alices-chat'));
    assert.deepEqual([left.checkpoints.length, left.messages.length], [1, 1]);
  });
}

for (const [name, connect] of Object.entries(connections)) {
  test(`${name}: the directory holds every chat of the caller's, the unlisted too, and nobody else's`, async () => {
    const { kept } = await setUp(connect);
    const hidden = await asAlice(() => kept.threads.create({ ...newChat, parentId: 'alices-chat' }));
    await asAlice(() => kept.threads.setKind(hidden.id, 'agent'));
    await asAlice(() => kept.threads.setMode(hidden.id, 'huddle', true));

    const directory = await asAlice(() => kept.threads.directory());
    assert.deepEqual(directory.map((chat) => chat.id).sort(), ['alices-chat', hidden.id].sort());
    assert.deepEqual(directory.find((chat) => chat.id === hidden.id)?.modes, ['huddle']);
    const bobs = await asBob(() => kept.threads.directory());
    assert.deepEqual(
      bobs.map((chat) => chat.id),
      ['bobs-chat']
    );
  });
}
