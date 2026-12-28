import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { emptyCheckpoint } from '@langchain/langgraph-checkpoint';
import { DatabaseSaver } from '@mempengy/core/agent/checkpointer';
import { migrations as computer } from '@mempengy/features/computer/server/migrations';
import { migrations as worker } from '@mempengy/features/worker/server/migrations';
import { migrations as review } from '@mempengy/features/code-review/server/migrations';
import { migrations as huddle } from '@mempengy/features/huddle/server/migrations';
import { HuddleRecords } from '@mempengy/features/huddle/server/records';
import { HuddleStore } from '@mempengy/features/huddle/server/store';
import type { HuddleDatabase } from '@mempengy/features/huddle/server/db-types';
import { ArtifactStore } from '@mempengy/core/artifacts';
import { CommentStore } from '@mempengy/core/comments';
import { ThreadStore } from '@mempengy/core/db';
import { openAppDatabase } from '@mempengy/core/domains';
import { storageRegistry } from '@mempengy/core/storage';
import { TranscriptStore } from '@mempengy/core/transcript-store';
import { exportAll } from '@mempengy/core/transfer/export';
import { applyImport } from '@mempengy/core/transfer/import';
import { createNodePlatform } from '@mempengy/core/platform';
import { bootCore } from '@mempengy/server/boot-core';
import { runAsLocalUser } from '../support/as-user';
import { setMissingOwnerPolicy } from '@mempengy/core/ownership';

const postgres = process.env.PENGY_TEST_POSTGRES;
const mysql = process.env.PENGY_TEST_MYSQL;
const backends = {
  postgres: postgres ? () => storageRegistry.openDatabase(postgres) : undefined,
  mysql: mysql ? () => storageRegistry.openDatabase(mysql) : undefined
};

for (const [name, make] of Object.entries(backends)) {
  test(`${name} core and feature database contracts`, { skip: !make }, async () => {
    const backend = await make!();
    const db = await openAppDatabase(backend);
    const threads = new ThreadStore(db);
    const transcripts = new TranscriptStore(db, threads);
    const artifacts = new ArtifactStore(db);
    const comments = new CommentStore(db);
    const thread = await threads.create(null, 'test', { title: 'Pangolin recipes' });
    try {
      assert.ok((await threads.searchTitles('pan rec', 'work')).some((row) => row.id === thread.id));
      const item = await transcripts.appendUser(thread.id, 'An unusual pangolin');
      assert.ok(item > 0);
      assert.equal((await transcripts.searchScoped('unus', { threadId: thread.id }))[0]?.threadId, thread.id);
      assert.ok(await transcripts.transcriptHas(thread.id, 'pangolin'));
      const doc = await artifacts.create(thread.id, 'Notes', 'Pangolin observations');
      assert.ok((await artifacts.search('observ', 'work')).some((row) => row.id === doc.id));
      const comment = await comments.add(thread.id, doc.id, { body: 'Recorded', quote: '', author: 'user' });
      assert.ok(comment.id > 0);
      await artifacts.write(thread.id, doc.id, { markdown: 'Revised findings' });
      assert.ok((await artifacts.search('find', 'work')).some((row) => row.id === doc.id));
      await assert.rejects(db.insertInto('items').values({ thread_id: randomUUID(), kind: 'user', json: '{}', at: Date.now() }).execute());
      const saver = await DatabaseSaver.open(db);
      const config = { configurable: { thread_id: thread.id, checkpoint_ns: '' } };
      const checkpoint = { ...emptyCheckpoint(), id: 'one' };
      const metadata = { source: 'loop' as const, step: 1, parents: {} };
      await saver.put(config, checkpoint, metadata);
      await saver.put(config, checkpoint, metadata);
      assert.equal((await DatabaseSaver.open(db)).latestCheckpointId(thread.id), 'one');
      assert.equal(typeof (await threads.get(thread.id))?.updatedAt, 'number');
    } finally {
      await db.deleteFrom('lg_checkpoints').where('thread', '=', thread.id).execute();
      await db.deleteFrom('threads').where('id', '=', thread.id).execute();
      await db.destroy();
    }

    for (const [id, modules] of Object.entries({ computer, worker, 'code-review': review })) {
      const feature = await backend.openFeature(id, modules);
      try {
        const names = (await feature.kysely.introspection.getTables()).map((table) => table.name);
        const expected = { computer: 'chat_access', worker: 'workers', 'code-review': 'review_sessions' };
        assert.ok(names.includes(expected[id as keyof typeof expected]));
      } finally {
        await feature.close();
      }
    }

    const feature = await backend.openFeature<HuddleDatabase>('huddle', huddle);
    const records = await HuddleRecords.open(feature);
    const store = new HuddleStore(records);
    const session = store.create(thread.id, 'Review');
    store.post({ huddleId: session.id, from: 'user', to: null, rootId: null, artifactId: null, quote: '', body: 'Live test', depth: 0 });
    await records.flush();
    await assert.rejects(
      feature.transaction(async (tx) => {
        await tx.deleteFrom('huddles').where('id', '=', session.id).execute();
        throw new Error('rollback');
      }),
      /rollback/
    );
    await feature.close();
    const reopened = await backend.openFeature<HuddleDatabase>('huddle', huddle);
    try {
      const restored = new HuddleStore(await HuddleRecords.open(reopened));
      assert.equal(restored.floor(session.id)[0].body, 'Live test');
      await reopened.kysely.deleteFrom('huddles').where('id', '=', session.id).execute();
    } finally {
      await reopened.close();
    }
  });

  test(`${name} server startup and restart`, { skip: !make }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'pengy-remote-'));
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        // A restarted server is a new process, which starts with the default policy.
        setMissingOwnerPolicy('single-user');
        const core = await bootCore({ dataDir, database: await make!(), ...createNodePlatform({ appVersion: 'test' }) });
        try {
          assert.ok(await runAsLocalUser(() => core.handlers['app:library']('test')));
        } finally {
          await core.shutdown();
        }
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
}

test('transfer between PostgreSQL and MySQL in both directions', { skip: !postgres || !mysql }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-transfer-'));
  const first = await openAppDatabase(await backends.postgres!());
  const second = await openAppDatabase(await backends.mysql!());
  try {
    for (const [source, target] of [
      [first, second],
      [second, first]
    ]) {
      const threads = new ThreadStore(source);
      const chat = await threads.create(null, 'test', { title: randomUUID() });
      await new TranscriptStore(source, threads).appendUser(chat.id, 'Test transfer');
      const artifact = await new ArtifactStore(source).create(chat.id, 'Transferred', 'Saved content');
      await new CommentStore(source).add(chat.id, artifact.id, { author: 'user', quote: '', body: 'Keep this' });
      const out = join(dir, 'archive.zip');
      const options = { dir, workspaceRoot: join(dir, 'workspaces') };
      await exportAll({ db: source, appVersion: 'test', out, ...options });
      const imported = await applyImport({ db: target, path: out, ...options });
      assert.ok(imported.chats > 0);
      assert.equal((await new ThreadStore(target).get(chat.id))?.title, chat.title);
      assert.equal((await applyImport({ db: target, path: out, ...options })).chats, 0);
      const [copied] = await new ArtifactStore(target).list(chat.id);
      assert.equal(copied.title, 'Transferred');
      assert.equal((await new CommentStore(target).list(chat.id))[0].docId, copied.id);
      const next = await new ArtifactStore(target).create(chat.id, 'After import', 'Next');
      assert.ok(next.id > copied.id);
      for (const db of [source, target]) {
        await db.deleteFrom('threads').where('id', '=', chat.id).execute();
      }
    }
  } finally {
    await first.destroy();
    await second.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});
