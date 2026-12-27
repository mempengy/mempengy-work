import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../../support/stores';
import { HuddleService } from '@mempengy/features/huddle/server/service';
import { PRESET_HATS } from '@mempengy/shared/features/huddle/common/hats';
import { newHuddleStore } from '../../support/huddle-db';

test('a member thread is not listed among the side chats of its huddle chat', async () => {
  const { db, threads } = openStores();
  const parent = await threads.create(null, 'm', { title: 'Chat' });
  const huddles = newHuddleStore(db);
  const service = new HuddleService({
    huddles,
    threads,
    artifacts: { list: async () => [] },
    comments: { add: async () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: async () => undefined, list: async () => [] },
    runs: { start: () => undefined, stop: () => undefined, isBusy: () => false },
    usage: () => 0,
    personaName: () => 'Pengy'
  });
  await service.start(parent.id, 'Review', [PRESET_HATS[0].id, PRESET_HATS[2].id]);
  const members = huddles.members(huddles.active(parent.id)!.id);
  assert.equal(members.length, 2, 'two members exist as threads');
  assert.deepEqual(await threads.sideChats(parent.id), [], 'the side chat list does not show them');
});
