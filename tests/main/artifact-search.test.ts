import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence';
import { saveText } from './save-text';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ArtifactStore } from '../../src/main/artifacts';
import { HIT_START } from '../../src/shared/search';
import { openStores } from '../support/stores';

async function setup() {
  const stores = openStores();
  const artifacts = new ArtifactStore(wrapSqliteDatabase(stores.db));

  const chat = async (mode: 'work' | 'code' = 'work') =>
    (await stores.threads.create(null, 'm', { title: 'Chat', projectId: null, parentId: null, workspaceId: null, mode })).id;
  const sideChat = async () => {
    const id = await chat();
    stores.db.prepare("UPDATE threads SET kind = 'side' WHERE id = ?").run(id);

    return id;
  };

  const found = async (query: string, mode: 'work' | 'code' = 'work') => (await artifacts.search(query, mode)).map((hit) => hit.title);

  return { ...stores, artifacts, chat, sideChat, found };
}

test('artifacts of every chat are found by title and text, title matches first, by prefix and without accents', async () => {
  const { artifacts, chat, found } = await setup();
  (await artifacts.create(await chat(), 'Notes', 'A word about the pangolin.'));
  (await artifacts.create(await chat(), 'Pangolin report', 'Nothing here.'));
  (await artifacts.create(await chat(), 'Café menu', 'Soup.'));
  assert.deepEqual(await found('pangol'), ['Pangolin report', 'Notes']);
  assert.deepEqual(await found('cafe'), ['Café menu']);
  assert.deepEqual(await found('  '), []);
  const [first, second] = (await artifacts.search('pangolin', 'work'));
  assert.equal(first.snippet, undefined, 'a match in the title alone has no snippet');
  assert.ok(second.snippet?.includes(HIT_START));
});

test('the index follows edits, renames and deletes, and a deleted chat', async () => {
  const { artifacts, chat, threads, found } = await setup();
  const threadId = await chat();
  const { id } = (await artifacts.create(threadId, 'Plan', 'about otters'));
  (await saveText(artifacts, threadId, id, 'about badgers'));
  assert.deepEqual(await found('otters'), []);
  assert.deepEqual(await found('badgers'), ['Plan']);
  (await artifacts.rename(threadId, id, 'Roadmap'));
  assert.deepEqual(await found('roadmap'), ['Roadmap']);
  (await artifacts.remove(threadId, id));
  assert.deepEqual(await found('badgers'), []);
  (await artifacts.create(threadId, 'Again', 'badgers'));
  await threads.delete(threadId);
  assert.deepEqual(await found('badgers'), []);
});

test('code and JSON are not searched, nor hidden chats or the other mode', async () => {
  const { artifacts, chat, sideChat, found } = await setup();
  (await artifacts.create(await chat(), 'Page', '<div class="quokka"></div>', { kind: 'html' }));
  (await artifacts.create(await sideChat(), 'Side quokka', 'x'));
  (await artifacts.create(await chat('code'), 'Code quokka', 'x'));
  assert.deepEqual(await found('quokka'), []);
  assert.deepEqual(await found('page'), ['Page']);
  assert.deepEqual(await found('quokka', 'code'), ['Code quokka']);
});

test('artifacts written before the index existed are indexed by the migration', async () => {
  const { db, artifacts, chat, found } = await setup();
  (await artifacts.create(await chat(), 'Old', 'wombat'));
  db.exec('DROP TRIGGER artifacts_fts_ai; DROP TRIGGER artifacts_fts_au; DROP TRIGGER artifacts_fts_ad; DROP TABLE artifacts_fts');
  const sql = readFileSync(new URL('../../drizzle/20261224132018_artifacts_fts/migration.sql', import.meta.url), 'utf8');
  db.exec(sql);
  assert.deepEqual(await found('wombat'), ['Old']);
});
