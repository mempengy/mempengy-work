import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { openStores } from '../../support/stores';
import { HuddleService } from '../../../contrib/huddle/server/service';
import { ChatHatStore, HatStore, hatLookup } from '../../../contrib/huddle/server/hat-store';
import { huddleTools } from '../../../contrib/huddle/server/tools';
import { DEFAULT_HATCH_LIMIT } from '../../../contrib/huddle/common/hats';
import { dropChatData } from '../../../contrib/huddle/server/data';
import { huddleDbOf, newHuddleStore } from '../../support/huddle-db';

const spec = { name: 'Security Reviewer', short: 'Finds exploitable holes', prompt: 'You are the Security Reviewer. Look for exploitable holes.' };

async function setup(opts: { enabled?: boolean; limit?: number } = {}) {
  const { db, threads } = openStores();
  const chat = (await threads.create(null, 'm', { title: 'Chat' }));
  const other = (await threads.create(null, 'm', { title: 'Other chat' }));
  const huddles = newHuddleStore(db);
  const custom = new HatStore(huddleDbOf(db));
  const chatHats = new ChatHatStore(huddleDbOf(db), custom);
  const service = new HuddleService({
    huddles,
    threads,
    artifacts: { list: async () => [] },
    comments: { add: async () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: async () => undefined, list: async () => [] },
    runs: { start: () => undefined, stop: () => undefined, isBusy: () => false },
    usage: () => 0,
    personaName: () => 'Pengy',
    hatOf: hatLookup(custom, chatHats),
    chatHats,
    hatchEnabled: () => opts.enabled ?? true,
    hatchLimit: () => opts.limit ?? DEFAULT_HATCH_LIMIT
  });

  return { db, chat, other, huddles, custom, chatHats, service };
}

test('a hatched expert belongs to its chat: found there, not in another chat, and gone with the chat', async () => {
  const { db, chat, other, chatHats, custom } = await setup();
  const hat = chatHats.create(chat.id, { ...spec, color: 4 }, 12);
  assert.match(hat.id, /^hatched-/);
  assert.equal(hat.hatched, true);
  const find = hatLookup(custom, chatHats);
  assert.equal(find(hat.id, chat.id)?.name, 'Security Reviewer');
  assert.equal(find(hat.id, other.id), undefined);
  assert.equal(find(hat.id), undefined);
  assert.equal(custom.list().length, 0);
  dropChatData(huddleDbOf(db), chat.id);
  assert.equal(chatHats.list(chat.id).length, 0);
});

test("names stay unique across presets, the user's experts and the chat, and the limit holds", async () => {
  const { chat, chatHats, custom } = await setup();
  assert.throws(() => chatHats.create(chat.id, { ...spec, name: 'critic', color: 2 }, 12), /already an expert named/);
  custom.save({ name: 'Brand Voice', color: 3, short: '', prompt: 'p' });
  assert.throws(() => chatHats.create(chat.id, { ...spec, name: 'Brand voice', color: 2 }, 12), /already an expert named/);
  chatHats.create(chat.id, { ...spec, color: 2 }, 2);
  assert.throws(() => chatHats.create(chat.id, { ...spec, color: 2 }, 2), /already an expert named/);
  chatHats.create(chat.id, { ...spec, name: 'Pricing Analyst', color: 2 }, 2);
  assert.throws(() => chatHats.create(chat.id, { ...spec, name: 'Third', color: 2 }, 2), /the most it may/);
});

test('a hatched expert joins a huddle, and is brought back later in the same chat with its thread', async () => {
  const { chat, huddles, service } = await setup();
  const hat = service.hatch(chat.id, spec);
  const first = (await service.start(chat.id, 'Check the launch', ['critic', hat.id]));
  const member = huddles.memberByName(first.id, 'Security Reviewer')!;
  assert.equal(member.hatId, hat.id);
  huddles.end(first.id, '');
  (await service.start(chat.id, 'Again', [hat.id]));
  const again = huddles.memberByName(huddles.active(chat.id)!.id, 'Security Reviewer')!;
  assert.equal(again.threadId, member.threadId);
  huddles.end(huddles.active(chat.id)!.id, '');
  await assert.rejects(() => service.start(chat.id, 'x', ['hatched-nope']), /There is no expert "hatched-nope"/);
});

test('hatching is refused when the setting is off, and the tool is left out', async () => {
  const { chat, service } = await setup({ enabled: false });
  assert.throws(() => service.hatch(chat.id, spec), /switched off/);
  assert.ok(!huddleTools(service).some((tool) => tool.name === 'huddle_hatch'));
  assert.ok(huddleTools(service, { hatch: true }).some((tool) => tool.name === 'huddle_hatch'));
});

test('hatch picks the least used colour when none is given', async () => {
  const { chat, service } = await setup();
  const first = service.hatch(chat.id, spec);
  const second = service.hatch(chat.id, { ...spec, name: 'Pricing Analyst' });
  assert.notEqual(first.color, second.color);
});

test('making a hatched expert permanent moves its members to the new expert and drops the hatched copy', async () => {
  const { chat, huddles, service, chatHats, custom } = await setup();
  const hat = service.hatch(chat.id, spec);
  const huddle = (await service.start(chat.id, 'Check', [hat.id]));
  const saved = chatHats.promote(chat.id, hat.id);
  assert.match(saved.id, /^custom-/);
  assert.equal(saved.hatched, undefined);
  assert.equal(custom.list().length, 1);
  assert.equal(chatHats.list(chat.id).length, 0);
  assert.equal(huddles.memberByName(huddle.id, 'Security Reviewer')!.hatId, saved.id);
  assert.equal(hatLookup(custom, chatHats)(saved.id, chat.id)?.name, 'Security Reviewer');
  assert.throws(() => chatHats.promote(chat.id, hat.id), /not hatched in this chat/);
});

test('making it permanent is refused when the name is taken', async () => {
  const { chat, chatHats, custom } = await setup();
  const hat = chatHats.create(chat.id, { ...spec, color: 2 }, 12);
  custom.save({ name: 'security reviewer', color: 3, short: '', prompt: 'p' });
  assert.throws(() => chatHats.promote(chat.id, hat.id), /already an expert named/);
});

test('a hatched expert always gives a first take, even when the facilitator leaves it on call', async () => {
  const { chat, huddles, service } = await setup();
  const hat = service.hatch(chat.id, spec);
  const huddle = (await service.start(chat.id, 'Check', ['critic', hat.id], { firstTake: ['critic'] }));
  assert.equal(huddles.memberByName(huddle.id, 'Security Reviewer')!.onCall, false);
  assert.equal(huddles.memberByName(huddle.id, 'Critic')!.onCall, false);
});

test('a hatched expert is dressed for its field, told or guessed, and an unknown field does not stop the hatch', async () => {
  const { chat, service, chatHats } = await setup();
  const told = service.hatch(chat.id, { ...spec, name: 'Akuntan Pajak', field: 'finance' });
  assert.ok(['coin', 'chart'].includes(told.avatar!.prop!));
  assert.equal(service.hatch(chat.id, { ...spec, name: 'Pastry Chef' }).avatar!.headwear, 'chef-hat');

  const hatch = huddleTools(service, { hatch: true }).find((tool) => tool.name === 'huddle_hatch')!;
  await hatch.invoke({ name: 'Night Gardener', prompt: 'You are the gardener.', field: 'horticulture' as never }, { configurable: { thread_id: chat.id } });
  assert.equal(chatHats.list(chat.id).find((hat) => hat.name === 'Night Gardener')?.avatar?.headwear, 'sun-hat');
  assert.match(JSON.stringify(z.toJSONSchema(hatch.schema as z.ZodType, { io: 'input' })), /"enum":\["engineering"/);
});
