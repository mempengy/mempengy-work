// What the huddle hands the core: a member's role, the notes and tools of every agent, and what it drops with a deleted chat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { huddleAgentExtension } from '@mempengy/features/huddle/server/agent-extension';
import { HUDDLE_MODE_NOTE, HUDDLE_NOTE } from '@mempengy/features/huddle/server/prompts';
import { huddleRunHooks } from '@mempengy/features/huddle/server/run-hooks';
import { HuddleService } from '@mempengy/features/huddle/server/service';
import { CONSULT_TOOLS, MEMBER_TOOLS, PRESET_HATS } from '@mempengy/shared/features/huddle/common/hats';
import { openStores } from '../../support/stores';
import { newHuddleStore } from '../../support/huddle-db';

async function setup() {
  const { db, threads } = openStores();
  const huddles = newHuddleStore(db);
  const busy = new Set<string>();
  const started: string[] = [];
  const service: HuddleService = new HuddleService({
    huddles,
    threads,
    artifacts: { list: async () => [] },
    comments: {} as never,
    runs: {
      start: (threadId) => {
        busy.add(threadId);
        started.push(threadId);
      },
      // As the app does: a stopped run ends at once, and the huddle hears of it.
      stop: (threadId) => {
        if (busy.delete(threadId)) {
          service.onTurnEnd(threadId);
        }
      },
      isBusy: (threadId) => busy.has(threadId)
    },
    usage: () => 0,
    personaName: () => 'Pengo',
    maxParallelAgents: () => 1
  });
  const hooks = huddleRunHooks({
    huddles,
    threads,
    hatOf: (id) => PRESET_HATS.find((hat) => hat.id === id),
    hatsOf: () => PRESET_HATS,
    defaultPermission: () => 'ask',
    personaName: () => 'Pengo',
    service: () => service,
    addressing: () => undefined
  });
  const chat = (await threads.create(null, 'm')).id;

  return { threads, huddles, service, hooks, chat, busy, started };
}

test('a member runs in a role of its own: the rules with the persona named, then its hat, and the member tools', async () => {
  const { service, huddles, hooks, chat } = await setup();
  const [hat] = PRESET_HATS;
  const huddle = await service.start(chat, 'Price it', [hat.id]);
  const [member] = huddles.members(huddle.id);
  const role = hooks.options?.(member.threadId)?.role;
  assert.ok(role?.prompt.includes('the facilitator, Pengo,'));
  assert.ok(role?.prompt.includes(hat.prompt));
  assert.equal(role?.tools, MEMBER_TOOLS);
  assert.equal(hooks.options?.(chat), undefined, 'the chat itself has no role');
  service.forceStop(huddle.id);
  assert.equal(hooks.options?.(member.threadId)?.role?.tools, CONSULT_TOOLS, 'once the huddle is closed it only reads');
});

test('Huddle mode adds its note until a huddle starts', async () => {
  const { threads, service, hooks, chat } = await setup();
  assert.deepEqual(hooks.notes?.(chat), []);
  await threads.setMode(chat, 'huddle', true);
  assert.deepEqual(hooks.notes?.(chat), [HUDDLE_MODE_NOTE]);
  await service.start(chat, 'Price it', [PRESET_HATS[0].id]);
  assert.deepEqual(hooks.notes?.(chat), []);
});

test('an agent hears of the huddle only when it has the tool to start one, and of the budget only when it is spent', async () => {
  const extension = huddleAgentExtension(() => ({ overBudget: (threadId) => threadId === 'spent', hasExpert: () => false }));
  assert.equal(extension.promptNote?.(new Set(['web_search'])), '');
  assert.equal(extension.promptNote?.(new Set(['huddle_start'])), HUDDLE_NOTE);
  assert.ok((extension.promptNote?.(new Set(['huddle_start', 'huddle_hatch'])) ?? '').length > HUDDLE_NOTE.length);
  assert.match(extension.refusalFor?.('spent') ?? '', /token budget/);
  assert.equal(extension.refusalFor?.('other'), undefined);
});

test('deleting a chat stops its huddle, so a member that ends on the way does not start the next one', async () => {
  const { service, huddles, chat, busy, started } = await setup();
  const huddle = await service.start(
    chat,
    'Price it',
    PRESET_HATS.slice(0, 3).map((hat) => hat.id)
  );
  assert.equal(started.length, 1, 'one runs, two wait their turn');
  service.forget(chat);
  assert.equal(started.length, 1);
  assert.equal(busy.size, 0);
  assert.equal(huddles.get(huddle.id)?.status, 'ended');
});

/** The instructions of the member with this name. */
function promptOf({ huddles, hooks }: Awaited<Awaited<ReturnType<typeof setup>>>, huddleId: string, name: string): string {
  return hooks.options!(huddles.memberByName(huddleId, name)!.threadId)!.role!.prompt;
}

/** The names listed under the heading that starts with `heading`. */
const listedUnder = (prompt: string, heading: string) =>
  (prompt.split('\n\n').find((part) => part.startsWith(heading)) ?? '')
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).split(':')[0]);

test('a member is told its teammates and the experts not in the huddle, and the lists follow who joins', async () => {
  const context = await setup();
  const { service, chat } = context;
  const huddle = await service.start(chat, 'Price it', ['critic', 'legal']);
  const before = promptOf(context, huddle.id, 'Critic');
  assert.deepEqual(listedUnder(before, 'The other experts'), ['Legal']);
  assert.deepEqual(listedUnder(before, 'Experts not in'), ['CFO', 'Researcher', 'Editor', 'Designer']);
  assert.match(before, /ask the facilitator for it by its full name/);

  await service.addMember(chat, 'finance');
  const after = promptOf(context, huddle.id, 'Critic');
  assert.deepEqual(listedUnder(after, 'The other experts'), ['Legal', 'CFO']);
  assert.ok(!listedUnder(after, 'Experts not in').includes('CFO'));
});

test('a member of a closed huddle is told to name experts to the user', async () => {
  const context = await setup();
  const { service, chat } = context;
  const huddle = await service.start(chat, 'Price it', ['critic', 'legal']);

  service.forceStop(huddle.id);
  const closed = promptOf(context, huddle.id, 'Critic');
  assert.match(closed, /give the user its full name/);
  assert.deepEqual(listedUnder(closed, 'The other experts'), []);
  assert.ok(listedUnder(closed, 'Experts not in').includes('Legal'));
});
