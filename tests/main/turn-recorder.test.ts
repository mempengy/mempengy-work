import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../support/stores';
import { SessionStore } from '../../src/main/sessions';
import { TurnRecorder } from '../../src/main/turn-recorder';
import type { AgentEvent } from '../../src/shared/events';

const done: AgentEvent = { type: 'run_end', threadId: 't', reason: 'done' };

/** A recorder over folders whose current state is a word in `now`: a snapshot of a folder is that word. */
async function setup({ sharesFolder = false } = {}) {
  const { threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts);
  const id = (await threads.create(null, 'm')).id;
  const now: Record<string, string> = { '/work': 'w0', '/added': 'a0' };
  const diffs: string[] = [];
  const recorder = new TurnRecorder(
    {
      threads,
      transcripts,
      sessions,
      projects: { rootOf: async () => '/work', projectOf: async () => undefined },
      snapshots: {
        track: async (folder) => {
          if (now[folder] === 'broken') {
            throw new Error('no access');
          }

          return now[folder];
        },
        diff: async (folder, from, to) => {
          diffs.push(`${folder} ${from}..${to}`);

          return { files: [{ path: 'x.txt', status: 'M', additions: 1, deletions: 0 }], additions: 1, deletions: 0, truncated: false };
        }
      }
    },
    () => sharesFolder
  );
  const say = (text: string) => sessions.user(id, text, { attachments: [], checkpointId: null });

  const start = async () => {
    const itemId = await say('go');
    recorder.begin(id, itemId);
    await recorder.recordStart(id, itemId, { workspace: '/work', folders: ['/added'] });

    return itemId;
  };

  const join = async (text: string) => {
    const captured = await recorder.capture(id, '/work', ['/added']);
    const itemId = await say(text);
    await recorder.joinMessage(id, itemId, captured);

    return itemId;
  };

  const changesShown = () => sessions.snapshot(id).state.blocks.filter((block) => block.kind === 'changes').length;

  return { id, now, diffs, recorder, transcripts, start, join, changesShown };
}

test('a message that joins mid-run ends the one before it, and the changes are measured from the first', async () => {
  const { id, now, diffs, recorder, transcripts, start, join, changesShown } = await setup();
  const first = await start();
  now['/work'] = 'w1';
  now['/added'] = 'a1';
  const second = await join('also this');
  now['/work'] = 'w2';
  await recorder.end(id, done);
  assert.deepEqual(await transcripts.turnOf(first), { start: 'w0', end: 'w1', root: '/work', folders: { '/added': { start: 'a0', end: 'a1' } } });
  assert.deepEqual(await transcripts.turnOf(second), { start: 'w1', end: 'w2', root: '/work', folders: { '/added': { start: 'a1', end: 'a1' } } });
  assert.deepEqual(diffs, ['/work w0..w2', '/added a0..a1']);
  assert.equal(changesShown(), 1);
});

test('a run that stops to ask the user leaves the turn open', async () => {
  const { id, now, recorder, transcripts, start } = await setup();
  const first = await start();
  await recorder.end(id, { type: 'run_end', threadId: id, reason: 'interrupted' });
  assert.equal((await transcripts.turnOf(first))?.end, null);
  now['/work'] = 'w1';
  await recorder.end(id, done);
  assert.equal((await transcripts.turnOf(first))?.end, 'w1');
});

test('nothing is recorded for a chat that works in another chat’s folder', async () => {
  const { id, now, diffs, recorder, transcripts, start, join, changesShown } = await setup({ sharesFolder: true });
  const first = await start();
  const second = await join('more');
  now['/work'] = 'w1';
  await recorder.end(id, done);
  assert.equal((await transcripts.turnOf(first))?.start ?? null, null);
  assert.equal((await transcripts.turnOf(second))?.start ?? null, null);
  assert.deepEqual(diffs, []);
  assert.equal(changesShown(), 0);
});

test('a folder that cannot be read is logged, and the others are still recorded', async () => {
  const warn = mock.method(console, 'warn', () => undefined);
  try {
    const { id, now, diffs, recorder, start, changesShown } = await setup();
    await start();
    now['/work'] = 'broken';
    now['/added'] = 'a1';
    await recorder.end(id, done);
    assert.equal(warn.mock.callCount(), 1);
    assert.deepEqual(diffs, ['/added a0..a1']);
    assert.equal(changesShown(), 1);
  } finally {
    warn.mock.restore();
  }
});
