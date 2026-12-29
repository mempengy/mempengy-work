// Experts ask the user what is the user's to decide: the card, where the answer goes, and what waits for it.
import { DatabaseClaims } from '@mempengy/core/data/database/claims';
import { huddleEventOf, toFeatureEvent } from '@mempengy/shared/features/huddle/common/events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentActor } from '@mempengy/shared/actor';
import type { AgentEvent } from '@mempengy/shared/events';
import { CONSULT_TOOLS, MEMBER_RULES, MEMBER_TOOLS, PRESET_HATS } from '@mempengy/shared/features/huddle/common/hats';
import type { ThreadItem } from '@mempengy/shared/ipc';
import { huddleRunHooks } from '@mempengy/features/huddle/server/run-hooks';
import { HuddleService } from '@mempengy/features/huddle/server/service';
import { huddleTools } from '@mempengy/features/huddle/server/tools';
import { ClaimStore } from '@mempengy/core/claims';
import { openStores } from '../../support/stores';
import { newHuddleStore } from '../../support/huddle-db';

const DISCOUNT = {
  question: 'How far may the discount go?',
  header: 'Discount',
  options: [{ label: 'Up to 10%' }, { label: 'Up to 17%' }],
  recommendation: 'Up to 10%, to keep the margin.',
  why: 'The price table rests on it.'
};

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
  const statusOf = () => huddles.get(huddle.id)!.status;

  return { db, claims, service, threads, huddles, hooks, huddle, chat, critic, finance, items, said, userSays, endTurn, finish, startsOf, statusOf };
}

/** The post a saved event is, if it is one. */
const posted = (event: AgentEvent) => {
  const huddleEvent = huddleEventOf(event);

  return huddleEvent?.type === 'huddle_post' ? huddleEvent : undefined;
};

test('a question shows on the card and in the chat, and nobody is stopped or woken for it', async () => {
  const { service, huddles, chat, finance, items, startsOf } = await setup();
  const { id } = service.askUser(finance, DISCOUNT);
  const [question] = service.info(chat)!.questions;
  assert.deepEqual(
    { id: question.id, name: question.name, question: question.question, options: question.options },
    { id, name: 'CFO', question: DISCOUNT.question, options: DISCOUNT.options }
  );
  assert.ok(items.some((item) => item.kind === 'event' && posted(item.event)?.text === DISCOUNT.question));
  assert.equal(huddles.member(finance)!.status, 'running');
  assert.equal(startsOf(chat).length, 0, 'the facilitator is told at its next turn, not woken');
  assert.match(service.inboxFor(chat)[0], /CFO asked the user a question.*do not answer it/s);
});

test('one asker has one question open at a time, and hears what others have asked', async () => {
  const { service, critic, finance } = await setup();
  service.askUser(finance, DISCOUNT);
  assert.throws(() => service.askUser(finance, { ...DISCOUNT, question: 'And the term?' }), /has not answered your last question/);
  const { others } = service.askUser(critic, { ...DISCOUNT, question: 'Who ran the survey?', options: [] });
  assert.deepEqual(
    others.map((other) => other.question),
    [DISCOUNT.question]
  );
  assert.throws(() => service.askUser(critic, { ...DISCOUNT, options: [{ label: 'Yes' }] }), /One option is not a choice/);
});

test('the answer wakes the one who asked and the facilitator, and every expert has it in its instructions', async () => {
  const { service, hooks, chat, critic, finance, said, endTurn, startsOf } = await setup();
  const { id } = service.askUser(finance, DISCOUNT);
  assert.match(hooks.options?.(critic)?.role?.prompt ?? '', /has not answered yet.*How far may the discount go/s);
  endTurn(finance);
  assert.equal(service.info(chat)!.members.find((member) => member.threadId === finance)!.doing, 'Waiting for your answer');
  service.answerQuestions(chat, [{ id, selected: ['Up to 10%'], text: 'and no more' }]);
  assert.match(startsOf(finance).at(-1)!, /Sam answered your question "How far may the discount go\?": Up to 10%\. and no more/);
  assert.match(startsOf(chat).at(-1)!, /Sam answered CFO's question.*tell that expert with the huddle_tell tool/s);
  assert.deepEqual(said, [{ text: 'Up to 10%. and no more', replyTo: 'CFO' }]);
  assert.equal(service.info(chat)!.questions.length, 0);
  const prompt = hooks.options?.(critic)?.role?.prompt ?? '';
  assert.match(prompt, /What the user has decided.*Answer: Up to 10%\. and no more/s);
  assert.match(prompt, /The goal the user approved.*Set the price/s);
});

test('a skipped question goes back to the expert, and one with no answer yet stays open', async () => {
  const { service, chat, critic, finance, endTurn, startsOf } = await setup();
  const skipped = service.askUser(finance, DISCOUNT).id;
  const left = service.askUser(critic, { ...DISCOUNT, question: 'Who ran the survey?' }).id;
  endTurn(finance);
  service.answerQuestions(chat, [
    { id: skipped, selected: [], isSkipped: true },
    { id: left, selected: [] }
  ]);
  assert.match(startsOf(finance).at(-1)!, /to your judgment\. Go with your recommendation\. List it in the assumptions argument/);
  assert.deepEqual(
    service.info(chat)!.questions.map((question) => question.id),
    [left]
  );
  service.answerQuestions(chat, [{ id: skipped, selected: ['Up to 17%'] }]);
  assert.equal(service.decisions(service.info(chat)!.id)[0].answer, '', 'a settled question is not answered again');
});

test('a huddle does not end over an open question, and goes on to its end once it is answered', async () => {
  const { service, chat, critic, finance, endTurn, finish, startsOf, statusOf } = await setup();
  const { id } = service.askUser(finance, DISCOUNT);
  await finish(critic);
  endTurn(chat);
  await finish(finance);
  assert.match(startsOf(chat).at(-1)!, /the user has not answered yet/);
  assert.throws(() => service.endFor(chat), /cannot end yet: the user has not answered/);
  endTurn(chat);
  assert.equal(statusOf(), 'running', 'every expert is done, but it waits for the user');
  service.answerQuestions(chat, [{ id, selected: ['Up to 10%'] }]);
  endTurn(chat);
  assert.equal(statusOf(), 'running', 'the expert is still working on the answer');
  endTurn(finance);
  endTurn(chat);
  assert.equal(statusOf(), 'ended');
});

test('the user can end it over an open question, and the report keeps apart who settled what', async () => {
  const { service, chat, critic, finance, endTurn, finish, startsOf, statusOf } = await setup();
  const { id } = service.askUser(finance, DISCOUNT);
  service.answerQuestions(chat, [{ id, selected: ['Up to 10%'] }]);
  assert.match(service.inboxFor(finance)[0], /answered your question/, 'an expert at work reads it at its next step');
  endTurn(chat);
  service.askUser(finance, { ...DISCOUNT, question: 'Who signs it off?' });
  await finish(critic, ['The survey is good enough', 'The survey is good enough']);
  endTurn(chat);
  await finish(finance);
  endTurn(chat);
  service.end(service.info(chat)!.id);
  assert.equal(statusOf(), 'ended');
  const request = startsOf(chat).at(-1)!;
  assert.match(request, /What the user decided:\n- How far may the discount go\? Answer: Up to 10%/);
  assert.match(request, /has not confirmed it:\n- Critic: The survey is good enough\n\n/);
  assert.match(request, /did not answer:\n- question \d+, from CFO: Who signs it off\?/);
  assert.match(request, /Decided by you.*Assumed, please confirm.*Still open/s);
});

test("an answer typed in the chat counts only in the user's own words, written after the question", async () => {
  const { service, chat, critic, finance, userSays, endTurn, startsOf } = await setup();
  userSays('Keep it cheap');
  const { id } = service.askUser(finance, DISCOUNT);
  endTurn(finance);
  assert.throws(() => service.userAnswered(chat, id, 'Keep it cheap'), /has not written those words since/);
  assert.throws(() => service.userAnswered(chat, id, 'Go to 17%'), /has not written those words since/);
  userSays('ok, ten percent  at most');
  assert.throws(() => service.userAnswered(critic, id, 'ten percent at most'), /Only the one who asked/);
  service.userAnswered(chat, id, 'Ten percent at most');
  assert.match(startsOf(finance).at(-1)!, /Ten percent at most/);
  assert.equal(startsOf(chat).length, 0, 'the facilitator recorded it, so it is not told');
  assert.throws(() => service.userAnswered(chat, id, 'Ten percent at most'), /There is no open question/);
});

test('the facilitator asks on the same card when experts are stuck, and is woken by the answer', async () => {
  const { service, chat, items, startsOf } = await setup();
  const { id } = service.askUser(chat, DISCOUNT);
  assert.equal(service.info(chat)!.questions[0].name, 'Pengy');
  assert.ok(items.some((item) => item.kind === 'event' && posted(item.event)?.from === 'persona'));
  service.answerQuestions(chat, [{ id, selected: ['Up to 17%'] }]);
  assert.match(startsOf(chat).at(-1)!, /answered your question.*Tell each expert it affects/s);
});

test('removing an expert withdraws its question, and the huddle that waited for it can close', async () => {
  const { service, chat, critic, finance, endTurn, finish, startsOf, statusOf } = await setup();
  service.askUser(finance, DISCOUNT);
  await finish(critic);
  endTurn(chat);
  await service.remove(chat, 'CFO');
  assert.equal(service.info(chat)!.questions.length, 0);
  assert.match(startsOf(chat).at(-1)!, /its question to the user is withdrawn/);
  endTurn(chat);
  assert.equal(statusOf(), 'ended');
});

test('an open question outlives a restart and goes with a fork', async () => {
  const { service, threads, huddles, huddle, chat, finance } = await setup();
  service.askUser(finance, DISCOUNT);
  service.recover();
  assert.equal(service.info(chat)!.status, 'paused');
  assert.equal(service.info(chat)!.questions.length, 1);
  const copied = (await threads.create(null, 'm')).id;
  const copy = huddles.copyTo(huddle.id, chat, { memberMap: new Map([[finance, copied]]), hatMap: new Map(), docMap: new Map(), commentMap: new Map() });
  const [question] = huddles.questions.open(copy.id);
  assert.equal(question.askedBy, agentActor(copied));
  assert.notEqual(question.messageId, huddles.questions.open(huddle.id)[0].messageId);
});

test('without a huddle there is no card, and the tool says what to use instead', async () => {
  const { service, huddle, chat, finance } = await setup();
  const ask = huddleTools(service).find((tool) => tool.name === 'huddle_ask_user') as unknown as {
    invoke: (input: unknown, config: unknown) => Promise<unknown>;
  };
  const input = { ...DISCOUNT };
  assert.match(String(await ask.invoke(input, { configurable: { thread_id: finance } })), /Asked the user \(question \d+\)/);
  service.forceStop(huddle.id);
  assert.match(String(await ask.invoke(input, { configurable: { thread_id: chat } })), /ask_user tool/);
});

test('experts are told what is the user’s to decide, and have the tool to ask', async () => {
  assert.match(MEMBER_RULES, /You advise; the user decides/);
  assert.match(MEMBER_RULES, /Agreement between experts.*is not the user's approval/);
  for (const name of ['huddle_ask_user', 'huddle_user_answered']) {
    assert.ok((MEMBER_TOOLS as readonly string[]).includes(name));
    assert.ok(!CONSULT_TOOLS.includes(name), 'a closed huddle has no card');
  }
});

test('claims are kept while a member waits for the user or a colleague, and dropped when it does not', async () => {
  const { db, claims, service, critic, finance, endTurn } = await setup();
  db.exec("INSERT INTO artifacts (id, thread_id, title, markdown, version, updated_at) SELECT 1, id, 'Brief', '', 1, 1 FROM threads LIMIT 1");
  const held = async () => (await claims.list(1)).map((claim) => claim.actor);
  await claims.claim(1, 'heading:Price', agentActor(finance), 60_000);
  await claims.claim(1, 'heading:Term', agentActor(critic), 60_000);

  service.askUser(finance, DISCOUNT);
  endTurn(finance);
  assert.deepEqual((await held()).sort(), [agentActor(critic), agentActor(finance)].sort());
  assert.equal(service.isWaiting(finance), true);

  await service.ask(critic, 'CFO', 'Which term?');
  endTurn(critic);
  assert.equal(service.isWaiting(critic), true, 'the one it asked can still answer');
  assert.ok((await held()).includes(agentActor(critic)));
});

test('a member that ends its run waiting for nothing lets its claims go', async () => {
  const { db, claims, service, finance, endTurn } = await setup();
  db.exec("INSERT INTO artifacts (id, thread_id, title, markdown, version, updated_at) SELECT 1, id, 'Brief', '', 1, 1 FROM threads LIMIT 1");
  await claims.claim(1, 'heading:Price', agentActor(finance), 60_000);
  endTurn(finance);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await claims.list(1), []);
  assert.equal(service.isWaiting(finance), false);
});

test('removing a member that waits lets its claims go', async () => {
  const { db, claims, service, chat, finance, endTurn } = await setup();
  db.exec("INSERT INTO artifacts (id, thread_id, title, markdown, version, updated_at) SELECT 1, id, 'Brief', '', 1, 1 FROM threads LIMIT 1");
  await claims.claim(1, 'heading:Price', agentActor(finance), 60_000);
  service.askUser(finance, DISCOUNT);
  endTurn(finance);
  await service.remove(chat, 'CFO');
  assert.deepEqual(await claims.list(1), []);
});
