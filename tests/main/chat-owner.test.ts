import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ThreadStore } from '../../src/main/db';
import { ProjectStore } from '../../src/main/projects';
import { HuddleStore } from '../../src/main/huddle/store';

const HAT = { id: 'h', name: 'H', prompt: '', initials: 'H', color: 2, short: '' };

function setup() {
  const threads = new ThreadStore(':memory:');
  const projects = new ProjectStore(threads.db, mkdtempSync(join(tmpdir(), 'pengy-owner-')));
  const huddles = new HuddleStore(threads.db);
  const chat = threads.create(null, 'm').id;
  const member = threads.create(null, 'm', { title: 'H', projectId: null, parentId: chat }).id;
  huddles.addMember(huddles.create(chat, 'goal').id, member, HAT);
  const side = (parent: string) => {
    const { id } = threads.clone(parent, { title: 'Side', copyTranscript: false });
    threads.markSideChat(id, { type: 'general', label: 'l', quote: '' });

    return id;
  };

  return { threads, projects, chat, member, side };
}

test('a huddle member and a side chat work in the folder of the chat they belong to', () => {
  const { threads, projects, chat, member, side } = setup();
  const nested = side(member);
  for (const id of [member, side(chat), nested]) {
    assert.equal(threads.resourceThreadId(id), chat);
    assert.equal(projects.rootOf(id), projects.rootOf(chat));
  }
});

test("deleting a huddle member leaves the chat's folder in place", () => {
  const { projects, chat, member } = setup();
  const root = projects.rootOf(chat);
  projects.forgetThread(member);
  assert.equal(existsSync(root), true);
});

test("a huddle member and a side chat of a worker work in the worker's worktree", () => {
  const { projects, chat, member, side } = setup();
  projects.worktreeOf = (id) => (id === chat ? '/worktree' : null);
  for (const id of [member, side(chat)]) {
    assert.equal(projects.rootOf(id), '/worktree');
    assert.equal(projects.foldersOf(id).readOnly, true);
  }
});
