import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../../support/stores';
import { HuddleService } from '@mempengy/features/huddle/server/service';
import { huddleTools } from '@mempengy/features/huddle/server/tools';
import { huddleAgentExtension } from '@mempengy/features/huddle/server/agent-extension';
import { interruptFor } from '@mempengy/core/agent/permissions';
import { MEMBER_TOOLS } from '@mempengy/shared/features/huddle/common/hats';
import { TOOLS, decide, type Context } from '@mempengy/shared/policy';
import { newHuddleStore } from '../../support/huddle-db';

const base: Context = {
  mode: 'ask',
  planning: false,
  sandboxOn: true,
  network: false,
  unsandboxed: false,
  sensitivePath: false,
  readOnly: false,
  allowlisted: false,
  destructive: false,
  awaitsAnswer: false
};

async function setup() {
  const { db, threads } = openStores();
  const parent = await threads.create(null, 'm', { title: 'Chat' });
  const started: string[] = [];
  const service = new HuddleService({
    huddles: newHuddleStore(db),
    threads,
    artifacts: { list: async () => [] },
    comments: { add: async () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: async () => undefined, list: async () => [] },
    runs: { start: (threadId) => void started.push(threadId), stop: () => undefined, isBusy: () => false },
    usage: () => 0,
    personaName: () => 'Pengy'
  });
  const tools = Object.fromEntries(huddleTools(service).map((tool) => [tool.name, tool]));
  const call = async (name: string, args: Record<string, unknown>, thread: string) =>
    String(
      await (tools[name] as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, { configurable: { thread_id: thread } })
    );

  return { parent, call, started, service };
}

test('every tool a member may use is in the policy table', async () => {
  for (const name of MEMBER_TOOLS) {
    assert.ok(TOOLS[name], `${name} has no policy entry`);
  }
});

test('starting or adding an expert costs money: it asks in every mode, and plan mode refuses it', async () => {
  assert.equal(TOOLS.huddle_start.effect, 'spend');
  assert.equal(TOOLS.huddle_add.effect, 'spend');
  assert.equal(TOOLS.huddle_remove.effect, 'spend', 'the user decides who is removed too');
  for (const mode of ['ask', 'edits', 'auto'] as const) {
    assert.equal(decide('huddle_start', 'work', { ...base, mode }), 'ask');
  }

  assert.equal(decide('huddle_start', 'work', { ...base, mode: 'auto', planning: true }), 'deny');
});

test('the facilitator starts a huddle, and a tool call names what happened in plain words', async () => {
  const { parent, call, started } = await setup();
  const out = await call('huddle_start', { goal: 'Check the price', hats: ['critic', 'finance'], first_take: ['critic', 'finance'] }, parent.id);
  assert.match(out, /Huddle started: Check the price/);
  assert.equal(started.length, 2, 'each member was started with its brief');
  assert.match(await call('huddle_start', { goal: 'again', hats: ['legal', 'critic'], first_take: ['legal'] }, parent.id), /already has a Huddle session/);
  assert.match(await call('huddle_add', { hat: 'nobody' }, parent.id), /There is no expert "nobody"/);
});

test('a Huddle session with one expert is refused: that is a question to the expert, not a Huddle session', async () => {
  const { parent, call, started } = await setup();
  assert.match(
    await call('huddle_start', { goal: 'Is this in Indonesia?', hats: ['legal'], first_take: ['legal'] }, parent.id),
    /One expert alone is not a Huddle session/
  );
  assert.match(await call('huddle_start', { goal: 'g', hats: ['legal', 'legal'], first_take: ['legal'] }, parent.id), /One expert alone/);
  assert.equal(started.length, 0);
});

test('a member posts to the floor, and a chat outside a huddle is told so', async () => {
  const { parent, call, started } = await setup();
  assert.match(await call('huddle_post', { text: 'hello' }, parent.id), /Only a member of Huddle/);
  await call('huddle_start', { goal: 'g', hats: ['critic', 'legal'], first_take: ['critic'] }, parent.id);
  const member = started[0];
  assert.match(await call('huddle_post', { text: 'My first take.' }, member), /^Posted to the floor \(message \d+\)\.$/);
});

test('no card is shown to add an expert who is already in the session', async () => {
  const { parent, call, service } = await setup();
  await call('huddle_start', { goal: 'g', hats: ['critic', 'legal'], first_take: ['critic'] }, parent.id);
  const extension = huddleAgentExtension(() => service);
  const gate = interruptFor('auto', { chat: 'work', isSureToFail: extension.isSureToFail }).huddle_add;
  const isAsking = (hat: string, ...otherCalls: string[]) =>
    gate.when!({
      toolCall: { name: 'huddle_add', args: { hat } as object },
      state: { messages: [{ tool_calls: ['huddle_add', ...otherCalls].map((name) => ({ name })) }] },
      runtime: { configurable: { thread_id: parent.id } }
    });

  assert.equal(isAsking('critic'), false);
  assert.equal(isAsking('finance'), true);
  assert.equal(isAsking('critic', 'huddle_remove'), true, 'removed first, so adding it again costs money');
  assert.match(await call('huddle_add', { hat: 'critic' }, parent.id), /already in this Huddle session/);
});
