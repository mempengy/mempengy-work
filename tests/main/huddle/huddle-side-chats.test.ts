import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../../support/stores';
import { HuddleService } from '../../../contrib/huddle/server/service';
import { HuddleStore } from '../../../contrib/huddle/server/store';
import { PRESET_HATS } from '../../../contrib/huddle/common/hats';

test('a member thread is not listed among the side chats of its huddle chat', () => {
  const { db, threads } = openStores();
  const parent = threads.create(null, 'm', { title: 'Chat' });
  const huddles = new HuddleStore(db);
  const service = new HuddleService({
    huddles,
    threads,
    artifacts: { list: () => [] },
    comments: { add: () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: () => undefined, list: () => [] },
    runs: { start: () => undefined, stop: () => undefined, isBusy: () => false },
    usage: () => 0,
    personaName: () => 'Pengy'
  });
  service.start(parent.id, 'Review', [PRESET_HATS[0].id, PRESET_HATS[2].id]);
  const members = huddles.members(huddles.active(parent.id)!.id);
  assert.equal(members.length, 2, 'two members exist as threads');
  assert.deepEqual(threads.sideChats(parent.id), [], 'the side chat list does not show them');
});
