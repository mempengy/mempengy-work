import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStores } from '../support/stores';
import { wrapSqliteDatabase } from '../../src/main/persistence';
import { ProjectStore } from '../../src/main/projects';
import { newHuddleStore } from '../support/huddle-db';

const HAT = { id: 'h', name: 'H', prompt: '', initials: 'H', color: 2, short: '' };

async function setup() {
  const { db, threads } = openStores();
  const projects = new ProjectStore(wrapSqliteDatabase(db), mkdtempSync(join(tmpdir(), 'pengy-owner-')));
  const huddles = newHuddleStore(db);
  const chat = (await threads.create(null, 'm')).id;
  const member = (await threads.create(null, 'm', { title: 'H', projectId: null, parentId: chat })).id;
  huddles.addMember(huddles.create(chat, 'goal').id, member, HAT);
  const side = async (parent: string) => {
    const { id } = await threads.clone(parent, { title: 'Side' });
    await threads.markSideChat(id, { type: 'general', label: 'l', quote: '' });

    return id;
  };

  return { threads, projects, chat, member, side };
}

test('a huddle member and a side chat work in the folder of the chat they belong to', async () => {
  const { threads, projects, chat, member, side } = await setup();
  const nested = await side(member);
  for (const id of [member, await side(chat), nested]) {
    assert.equal(await threads.resourceThreadId(id), chat);
    assert.equal(await projects.rootOf(id), await projects.rootOf(chat));
  }
});

test("deleting a huddle member leaves the chat's folder in place", async () => {
  const { projects, chat, member } = await setup();
  const root = await projects.rootOf(chat);
  await projects.forgetThread(member);
  assert.equal(existsSync(root), true);
});

test("a huddle member and a side chat of a worker work in the worker's worktree", async () => {
  const { projects, chat, member, side } = await setup();
  projects.worktreeOf = (id) => (id === chat ? '/worktree' : null);
  for (const id of [member, await side(chat)]) {
    assert.equal(await projects.rootOf(id), '/worktree');
    assert.equal((await projects.foldersOf(id)).readOnly, true);
  }
});
