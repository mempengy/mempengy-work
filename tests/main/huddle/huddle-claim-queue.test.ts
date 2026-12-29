// A refused member stands in line for the part, and is woken when it is free. Nobody polls.
import { DatabaseClaims } from '@mempengy/core/data/database/claims';
import { toFeatureEvent } from '@mempengy/shared/features/huddle/common/events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentActor } from '@mempengy/shared/actor';
import { PRESET_HATS } from '@mempengy/shared/features/huddle/common/hats';
import type { ThreadItem } from '@mempengy/shared/ipc';
import { huddleRunHooks } from '@mempengy/features/huddle/server/run-hooks';
import { HuddleService } from '@mempengy/features/huddle/server/service';
import { ClaimStore } from '@mempengy/core/claims';
import { openStores } from '../../support/stores';
import { newHuddleStore } from '../../support/huddle-db';

async function setup() {
  const { db, threads, appDb } = openStores();
  const huddles = newHuddleStore(db);
  const busy = new Set<string>();
  const starts: { threadId: string; text: string }[] = [];
  const items: ThreadItem[] = [];
  const said: { text: string; replyTo?: string }[] = [];
  const chat = (await threads.create(null, 'm', { title: 'Chat' })).id;
  const claims = new ClaimStore(new DatabaseClaims(appDb), () => 'Someone');
  const userSays = (text: string) => void items.push({ kind: 'user', text } as ThreadItem);
  const service: HuddleService = new HuddleService({
    huddles,
    threads,
    claims,
    artifacts: { list: async () => [] },
    comments: { add: async () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: async () => undefined, list: async () => [] },
    runs: {
      start: (threadId, text) => {
        busy.add(threadId);
        starts.push({ threadId, text });
      },
      stop: (threadId) => {
        if (busy.delete(threadId)) {
          service.onTurnEnd(threadId);
        }
      },
      isBusy: (threadId) => busy.has(threadId)
    },
    usage: () => 0,
    personaName: () => 'Pengy',
    userName: () => 'Sam',
    recordUser: (_threadId, text, replyTo) => {
      said.push({ text, replyTo });
      userSays(text);
    },
    transcriptOf: () => items,
    emit: (_threadId, event) => {
      if (event.type === 'huddle_post') {
        items.push({ kind: 'event', event: toFeatureEvent(event), at: 1 });
      }
    }
  });
  const hooks = huddleRunHooks({
    huddles,
    threads,
    hatOf: (id) => PRESET_HATS.find((hat) => hat.id === id),
    hatsOf: () => PRESET_HATS,
    defaultPermission: () => 'ask',
    personaName: () => 'Pengy',
    service: () => service,
    addressing: () => undefined
  });
  const huddle = await service.start(chat, 'Set the price', ['critic', 'finance']);
  const [critic, finance] = huddles.members(huddle.id).map((member) => member.threadId);
  const endTurn = (threadId: string) => {
    busy.delete(threadId);
    service.onTurnEnd(threadId);
  };

  const finish = async (threadId: string, assumptions?: string[]) => {
    await service.done(threadId, 'Checked.', 'done', assumptions);
    endTurn(threadId);
  };

  const startsOf = (threadId: string) => starts.filter((start) => start.threadId === threadId).map((start) => start.text);
  const statusOf = async () => huddles.get(huddle.id)!.status;

  return { db, claims, service, threads, huddles, hooks, huddle, chat, critic, finance, items, said, userSays, endTurn, finish, startsOf, statusOf };
}

const HELD = /is being edited by Someone/;

async function queueSetup() {
  const world = await setup();
  const { db, claims, critic, finance, huddle, huddles } = world;
  db.exec("INSERT INTO artifacts (id, thread_id, title, markdown, version, updated_at) SELECT 1, id, 'Brief', '', 1, 1 FROM threads LIMIT 1");
  const [holder, waiter] = [agentActor(critic), agentActor(finance)];
  const take = async (part: string, actor: typeof holder) => await claims.claim(1, part, actor, 60_000);
  const heldBy = async () => (await claims.list(1)).map((claim) => `${claim.actor === holder ? 'critic' : 'finance'} ${claim.part}`);
  const waitingFor = (threadId: string) => world.service.info(world.chat)!.members.find((member) => member.threadId === threadId)!.doing;

  return { ...world, holder, waiter, take, heldBy, waitingFor, huddleId: huddle.id, inbox: (threadId: string) => huddles.hasInbox(threadId) };
}

test('a refused member waits in line, and is woken holding the part when the holder is done', async () => {
  const { take, holder, waiter, heldBy, critic, finance, endTurn, startsOf, waitingFor, statusOf } = await queueSetup();
  await take('heading:Price', holder);
  await assert.rejects(() => take('heading:Price', waiter), /in line/);
  endTurn(finance);
  waitingFor(finance);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(waitingFor(finance), /^Waiting for /);
  const before = startsOf(finance).length;

  endTurn(critic);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(await heldBy(), ['finance heading:Price']);
  assert.equal(startsOf(finance).length, before + 1);
  assert.match(startsOf(finance).at(-1)!, /heading:Price of #1 is yours/);
  assert.equal(await statusOf(), 'running');
});

test('a write that is refused puts the writer in line too', async () => {
  const { claims, take, holder, waiter, heldBy } = await queueSetup();
  await take('heading:Price', holder);
  await assert.rejects(async () => await claims.assertUntouched(1, waiter, () => true), /in line/);
  await claims.releaseAll(holder);
  assert.deepEqual(await heldBy(), ['finance heading:Price']);
});

test('nobody is put in line in a circle', async () => {
  const { take, holder, waiter } = await queueSetup();
  await take('heading:Price', holder);
  await take('heading:Term', waiter);
  await assert.rejects(() => take('heading:Price', waiter), /in line/);
  await assert.rejects(() => take('heading:Term', holder), /they are waiting for/);
});

test('a member in line cannot report itself done until it leaves the line, and the huddle is not ended for it', async () => {
  const { service, claims, take, holder, waiter, finance, chat, heldBy } = await queueSetup();
  await take('heading:Price', holder);
  await assert.rejects(() => take('heading:Price', waiter), HELD);
  await assert.rejects(() => service.done(finance, 'Done.'), /still in line/);
  assert.throws(() => service.endFor(chat), /heading:Price|not weighed in/);
  assert.equal(await claims.line.leave(1, waiter, 'heading:Price'), true);
  await service.done(finance, 'Done.');
  await claims.releaseAll(holder);
  assert.deepEqual(await heldBy(), []);
});

test('the user releases a lock: the next in line gets it, and the holder is told once on its next write', async () => {
  const { service, claims, take, holder, waiter, chat, heldBy } = await queueSetup();
  await take('heading:Price', holder);
  await assert.rejects(() => take('heading:Price', waiter), HELD);
  service.releaseClaim(chat, { artifactId: 1, part: 'heading:Price', actor: holder });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await heldBy(), ['finance heading:Price']);
  await assert.rejects(async () => await claims.assertUntouched(1, holder, () => false), /released your lock/);
  await claims.assertUntouched(1, holder, () => false);
});

test('ending the huddle clears the line and gives nothing away', async () => {
  const { service, take, holder, waiter, huddleId, heldBy, finance, startsOf } = await queueSetup();
  await take('heading:Price', holder);
  await assert.rejects(() => take('heading:Price', waiter), HELD);
  const before = startsOf(finance).length;
  service.forceStop(huddleId);
  assert.deepEqual(await heldBy(), []);
  assert.equal(startsOf(finance).length, before);
});

test('after a restart nobody stays in line: they are told to claim again', async () => {
  const { service, claims, take, holder, waiter, finance, inbox, huddles } = await queueSetup();
  await take('heading:Price', holder);
  await assert.rejects(() => take('heading:Price', waiter), HELD);
  service.recover();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await claims.line.waitsOf(waiter), []);
  assert.equal(inbox(finance), true);
  assert.match(huddles.takeInbox(finance).at(-1)!.body, /no longer in line for heading:Price of #1/);
});
