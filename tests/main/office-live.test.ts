// Any window may have the file open, so every window is asked and the one with an editor on it answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OfficeLive } from '@mempengy/features/office/server/live';

test('an answer from any window counts, whatever the others said before it', async () => {
  const asked: number[] = [];
  const live = new OfficeLive((request) => {
    asked.push(request.rid);

    return 2;
  });
  const session = live.begin(7);
  live.reply(asked[0], null);
  live.reply(asked[0], { docId: 7 });
  assert.deepEqual(await session, { docId: 7 });
});

test('it is null as soon as every window has said it has no editor on the file', async () => {
  const asked: number[] = [];
  const live = new OfficeLive((request) => {
    asked.push(request.rid);

    return 2;
  }, 60_000);
  const session = live.begin(7);
  live.reply(asked[0], null);
  live.reply(asked[0], null);
  assert.equal(await session, null);
});

test('it is null at once with no window open', async () => {
  assert.equal(await new OfficeLive(() => 0, 60_000).begin(7), null);
});
