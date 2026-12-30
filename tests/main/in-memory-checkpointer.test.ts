// The in-memory checkpointer (agents with no database) rewinds and copies a chat's graph state as the database one does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyCheckpoint } from '@langchain/langgraph-checkpoint';
import { InMemoryCheckpointer } from '@mempengy/core/agent/checkpoints/checkpointer';

/** Saves three root checkpoints in a row, each the parent of the next, and returns their ids. */
async function threeCheckpoints(saver: InMemoryCheckpointer, threadId: string) {
  const ids: string[] = [];
  for (const step of [0, 1, 2]) {
    const checkpoint = { ...emptyCheckpoint(), id: `cp-${step}` };
    const parent = ids.at(-1);
    await saver.put({ configurable: { thread_id: threadId, checkpoint_ns: '', ...(parent ? { checkpoint_id: parent } : {}) } }, checkpoint, {
      source: 'loop',
      step,
      parents: {}
    });
    ids.push(checkpoint.id);
  }

  return ids;
}

async function loadedId(saver: InMemoryCheckpointer, threadId: string) {
  const loaded = await saver.getTuple({ configurable: { thread_id: threadId, checkpoint_ns: '' } });

  return loaded?.checkpoint.id;
}

test('rewinding drops what came after, so the next run resumes from that checkpoint', async () => {
  const saver = new InMemoryCheckpointer();
  const [first, second] = await threeCheckpoints(saver, 'chat');
  await saver.truncateTo('chat', second);
  assert.equal(await loadedId(saver, 'chat'), second);
  assert.equal(await saver.latestCheckpointId('chat'), second);
  await saver.truncateTo('chat', first);
  assert.equal(await loadedId(saver, 'chat'), first);
  await assert.rejects(saver.truncateTo('chat', 'unknown'), /was not found/);
});

test('copying up to a checkpoint copies nothing after it', async () => {
  const saver = new InMemoryCheckpointer();
  const [first, second, third] = await threeCheckpoints(saver, 'source');
  await saver.copyThread('source', 'fork', second);
  assert.equal(await loadedId(saver, 'fork'), second);
  assert.deepEqual(Object.keys(saver.storage['fork']['']).sort(), [first, second]);
  assert.equal(await loadedId(saver, 'source'), third);
});
