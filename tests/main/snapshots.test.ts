import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SnapshotStore } from '@mempengy/core/snapshots';

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'snap-'));
  const work = join(base, 'work');
  mkdirSync(work);

  return { work, store: new SnapshotStore(join(base, 'data')) };
}

const put = (workspacePath: string, filePath: string, content: string) => {
  mkdirSync(join(workspacePath, filePath, '..'), { recursive: true });
  writeFileSync(join(workspacePath, filePath), content);
};

const text = (workspacePath: string, filePath: string) => readFileSync(join(workspacePath, filePath), 'utf8');

test('a turn in a folder that is not a git repository is diffed and reverted', async () => {
  const { work, store } = setup();
  put(work, 'keep.txt', 'keep\n');
  put(work, 'a.txt', 'one\ntwo\n');
  put(work, 'gone.txt', 'bye\n');
  const start = await store.track(work);
  assert.ok(start);
  put(work, 'a.txt', 'one\n2\nthree\n');
  put(work, 'new/b.txt', 'hello\n');
  rmSync(join(work, 'gone.txt'));
  const end = await store.track(work);
  assert.ok(end && end !== start);

  const diff = await store.diff(work, start, end);
  const by = Object.fromEntries(diff.files.map((file) => [file.path, file]));
  assert.equal(by['a.txt'].status, 'M');
  assert.equal(by['new/b.txt'].status, 'A');
  assert.equal(by['gone.txt'].status, 'D');
  assert.equal(by['a.txt'].additions, 2);
  assert.equal(by['a.txt'].deletions, 1);
  assert.equal(diff.additions, 3);
  assert.equal(await store.readAt(work, start, 'a.txt'), 'one\ntwo\n');
  assert.equal(await store.readAt(work, start, 'new/b.txt'), null);

  put(work, 'keep.txt', 'edited by the user\n'); // not touched by the chat: must survive
  const shown = await store.preview(work, [{ start, end }]);
  assert.deepEqual(shown.map((file) => `${file.status} ${file.path}`).sort(), ['A gone.txt', 'D new/b.txt', 'M a.txt']);
  await store.revert(work, [{ start, end }]);
  assert.equal(text(work, 'a.txt'), 'one\ntwo\n');
  assert.equal(text(work, 'gone.txt'), 'bye\n');
  assert.ok(!existsSync(join(work, 'new/b.txt')));
  assert.equal(text(work, 'keep.txt'), 'edited by the user\n');
});

test('reverting several turns goes back to the start of the first, and a turn with no end uses the folder as it is', async () => {
  const { work, store } = setup();
  put(work, 'f.txt', 'v0\n');
  const s1 = await store.track(work);
  put(work, 'f.txt', 'v1\n');
  const e1 = await store.track(work);
  put(work, 'g.txt', 'new\n');
  const s2 = await store.track(work);
  put(work, 'f.txt', 'v2\n'); // turn 2 never ended
  await store.revert(work, [
    { start: s1, end: e1 },
    { start: s2, end: null }
  ]);
  assert.equal(text(work, 'f.txt'), 'v0\n');
  assert.ok(!existsSync(join(work, 'g.txt')) || text(work, 'g.txt') === 'new\n');
});

test("ignored folders, the folder's own .git, and big files are left out", async () => {
  const { work, store } = setup();
  put(work, 'a.txt', 'a');
  const snapshot = await store.track(work);
  put(work, 'node_modules/x/index.js', 'x');
  put(work, '.git/config', 'x');
  writeFileSync(join(work, 'huge.bin'), Buffer.alloc(3 * 1024 * 1024));
  const e = await store.track(work);
  assert.equal(e, snapshot);
});

test('without a usable folder snapshots are off', async () => {
  const { store } = setup();
  assert.equal(await store.track('/nonexistent/folder/for/pengy'), null);
});
