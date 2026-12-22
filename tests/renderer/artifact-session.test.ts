import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ArtifactSession } from '../../src/renderer/src/components/artifact-session';
import type { Artifact } from '../../src/shared/ipc';

// editor-state looks for the app's bridge as it loads.
(globalThis as { window?: unknown }).window ??= {};
const { flushEditors, onFlushEditors } = await import('../../src/renderer/src/components/editor-state');

/** A store of one artifact that behaves like the main process: a save based on an older text is not written. */
function setup(text = 'one') {
  const db = { text, saves: [] as string[], fail: false, gate: Promise.resolve() as Promise<unknown> };
  const row = () => ({ id: 1, kind: 'html', title: 'T', markdown: db.text, version: 1, actor: 'persona' }) as unknown as Artifact;
  const session = new ArtifactSession({
    load: async () => row(),
    save: async (next, base) => {
      await db.gate;
      if (db.fail) {
        throw new Error('disk full');
      }

      if (base !== db.text) {
        return row();
      }

      db.saves.push(next);
      db.text = next;

      return row();
    },
    restore: async () => {
      db.text = 'old';

      return row();
    }
  });

  return { db, session, now: () => session.state.value };
}

test('typing is saved once, after a pause', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { db, session } = setup();
    await session.refresh();
    session.edit('one t');
    session.edit('one two');
    assert.deepEqual(db.saves, []);
    mock.timers.tick(1000);
    await session.flush();
    assert.deepEqual(db.saves, ['one two']);
    assert.equal(session.dirty, false);
  } finally {
    mock.timers.reset();
  }
});

test('closing right after typing still saves it', async () => {
  const { db, session } = setup();
  await session.refresh();
  session.edit('two');
  await session.flush();
  assert.equal(db.text, 'two');
});

test("the agent's change shows in an editor with nothing unsaved", async () => {
  const { db, session, now } = setup();
  await session.refresh();
  db.text = 'agent';
  await session.refresh();
  assert.equal(now().draft, 'agent');
});

test("an agent's change while typing replaces neither text until the user chooses", async () => {
  for (const choice of ['mine', 'theirs']) {
    const { db, session, now } = setup();
    await session.refresh();
    session.edit('mine');
    db.text = 'agent';
    await session.refresh();
    assert.equal(now().draft, 'mine');
    assert.equal(now().theirs?.markdown, 'agent');
    session.edit('mine!');
    await session.flush();
    assert.equal(db.text, 'agent', 'nothing is written before the choice');
    if (choice === 'mine') {
      await session.keepMine();
    } else {
      session.takeTheirs();
    }

    assert.equal(now().theirs, null);
    assert.equal(now().draft, choice === 'mine' ? 'mine!' : 'agent');
    assert.equal(db.text, now().draft);
  }
});

test('a save finds a change the editor had not heard of yet', async () => {
  const { db, session, now } = setup();
  await session.refresh();
  db.text = 'agent';
  session.edit('mine');
  await session.flush();
  assert.equal(db.text, 'agent');
  assert.equal(now().theirs?.markdown, 'agent');
  assert.equal(now().draft, 'mine');
});

test('a failed save keeps the text, says why, and is tried again', async () => {
  const { db, session, now } = setup();
  await session.refresh();
  db.fail = true;
  session.edit('two');
  await session.flush();
  assert.equal(now().error, 'disk full');
  assert.equal(now().draft, 'two');
  assert.equal(now().saving, false);
  db.fail = false;
  await session.flush();
  assert.equal(now().error, null);
  assert.equal(db.text, 'two');
});

test('typing during a save, and a reload waiting behind it, keep what was typed', async () => {
  const { db, session, now } = setup();
  await session.refresh();
  let open = () => {};
  db.gate = new Promise<void>((resolve) => (open = resolve));
  session.edit('two');
  const saving = session.flush();
  const reload = session.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  session.edit('two three');
  open();
  await Promise.all([saving, reload]);
  assert.equal(now().draft, 'two three');
  assert.equal(now().theirs, null, 'its own save is not a conflict');
  await session.flush();
  assert.deepEqual(db.saves, ['two', 'two three']);
});

test('going back to an earlier version saves unsaved typing first', async () => {
  const { db, session, now } = setup();
  await session.refresh();
  session.edit('two');
  await session.restore(1);
  assert.deepEqual(db.saves, ['two']);
  assert.equal(now().draft, 'old');
});

test('a send waits for every open editor, and one that fails does not hold up the others', async () => {
  const done: string[] = [];
  const off = [
    onFlushEditors(async () => {
      throw new Error('no');
    }),
    onFlushEditors(async () => void done.push('a')),
    onFlushEditors(async () => void done.push('b'))
  ];
  await flushEditors();
  assert.deepEqual(done, ['a', 'b']);
  off.forEach((dispose) => dispose());
  await flushEditors();
  assert.equal(done.length, 2);
});
