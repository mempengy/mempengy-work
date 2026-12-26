import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence/sqlite-dialect';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';
import { CommentStore } from '../../src/main/comments';
import { artifactTools } from '../../src/main/agent/tools/artifact-tools';
import { BLANK_DOC } from '../../src/shared/blank-doc';

test('a create with a title in use changes nothing unless replace is passed', async () => {
  const db = new DatabaseSync(':memory:');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(wrapSqliteDatabase(db));
  const create = artifactTools(store, new CommentStore(wrapSqliteDatabase(db))).find((tool) => tool.name === 'artifact_create')!;
  const call = async (args: { title: string; markdown: string; replace?: boolean }) => String(await create.invoke(args, { configurable: { thread_id: 't1' } }));
  (await store.create('t1', 'Untitled document', ''));
  assert.match(await call({ title: 'Untitled document', markdown: 'filled' }), /^Replaced/);
  assert.match(await call({ title: 'untitled document', markdown: 'again' }), /already exists, so nothing was changed/);
  assert.equal((await store.get('t1', 1))!.markdown, 'filled\n');
  assert.match(await call({ title: 'Untitled document', markdown: 'again', replace: true }), /^Replaced/);
});

test('a new doc with only the empty title and body can be filled without replace', async () => {
  const db = new DatabaseSync(':memory:');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(wrapSqliteDatabase(db));
  const create = artifactTools(store, new CommentStore(wrapSqliteDatabase(db))).find((tool) => tool.name === 'artifact_create')!;
  const call = async (args: { title: string; markdown: string; replace?: boolean }) => String(await create.invoke(args, { configurable: { thread_id: 't1' } }));
  (await store.create('t1', 'Untitled document', BLANK_DOC));
  assert.match(await call({ title: 'Untitled document', markdown: '# Filled\n\nBody' }), /^Replaced/);
  assert.match(await call({ title: 'Untitled document', markdown: 'again' }), /already exists, so nothing was changed/);
});
