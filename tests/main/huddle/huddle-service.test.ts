import { toFeatureEvent } from '../../../contrib/huddle/common/events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../../support/stores';
import type { HuddleStore } from '../../../contrib/huddle/server/store';
import { HuddleService } from '../../../contrib/huddle/server/service';
import { PRESET_HATS } from '../../../contrib/huddle/common/hats';
import { agentActor } from '../../../src/shared/actor';
import type { ThreadItem } from '../../../src/shared/ipc';
import { newHuddleStore } from '../../support/huddle-db';

/** Records what the service starts and stops. A thread is busy only when a test says so. */
class FakeRuns {
  starts: [string, string][] = [];
  stops: string[] = [];
  busy = new Set<string>();
  start(threadId: string, text: string) {
    this.starts.push([threadId, text]);
  }

  stop(threadId: string) {
    this.stops.push(threadId);
  }

  isBusy(threadId: string) {
    return this.busy.has(threadId);
  }
}

async function setup(limits: { threadLimit?: () => number; depthLimit?: () => number } = {}) {
  const { db, threads } = openStores();
  const parent = (await threads.create(null, 'm', { title: 'Chat' }));
  const runs = new FakeRuns();
  const summary = { text: 'Decided: ship.' };
  const spent = { n: 0 };
  const events: { threadId: string; ev: { type: string; [k: string]: unknown } }[] = [];
  const huddles = newHuddleStore(db);
  const service = new HuddleService({
    huddles,
    threads,
    artifacts: { list: async () => [] },
    comments: { add: async () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: async () => undefined, list: async () => [] },
    runs,
    usage: () => spent.n,
    personaName: () => 'Pengy',
    summaryOf: () => summary.text,
    emit: (threadId, ev) => events.push({ threadId, ev }),
    ...limits
  });
  const hat = (id: string) => PRESET_HATS.find((preset) => preset.id === id)!.id;
  /** The member thread for a hat, by name. */
  const memberOf = (name: string) => huddles.memberByName(huddles.active(parent.id)!.id, name)!.threadId;

  return { threads, parent, runs, huddles, service, hat, memberOf, summary, events, spent };
}

test('an ask wakes an idle member with the question, formatted as a message from the asker', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review the price', [hat('critic'), hat('legal')]));
  const legal = memberOf('Legal');
  const critic = memberOf('Critic');
  service.onTurnEnd(critic);
  service.onTurnEnd(legal);
  runs.starts = [];
  (await service.ask(critic, 'Legal', 'Is the clause binding?'));
  assert.equal(runs.starts.length, 1);
  assert.equal(runs.starts[0][0], legal);
  assert.match(
    runs.starts[0][1],
    /^\[Huddle\] Critic asks you in thread \d+:\nIs the clause binding\?\nHow to answer: call the huddle_reply tool with thread_id \d+/
  );
  assert.equal(huddles.member(legal)!.status, 'running');
});

test('a busy member gets the message through its inbox at its next step, not as a second run', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const legal = memberOf('Legal');
  const critic = memberOf('Critic');
  service.onTurnEnd(critic);
  service.onTurnEnd(legal);
  runs.starts = [];
  runs.busy.add(legal);
  (await service.ask(critic, 'Legal', 'Check the term?'));
  assert.equal(runs.starts.length, 0, 'no second run for a busy member');
  assert.equal(huddles.hasInbox(legal), true);
  const taken = service.inboxFor(legal);
  assert.equal(taken.length, 1);
  assert.match(taken[0], /asks you/);
  assert.equal(huddles.hasInbox(legal), false);
});

test('a fourth runnable member waits in queue and starts when a running one ends', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('finance'), hat('legal'), hat('researcher')]));
  const huddleId = huddles.active(parent.id)!.id;
  // Two agents run at once by default: the others wait, and the one that has waited longest starts first.
  const legal = memberOf('Legal');
  const researcher = memberOf('Researcher');
  const critic = memberOf('Critic');
  assert.equal(huddles.members(huddleId).find((member) => member.threadId === legal)!.status, 'queued');
  assert.equal(huddles.members(huddleId).find((member) => member.threadId === researcher)!.status, 'queued');
  assert.ok(!runs.starts.some(([startedThreadId]) => startedThreadId === legal || startedThreadId === researcher));
  service.onTurnEnd(critic);
  assert.ok(
    runs.starts.some(([startedThreadId]) => startedThreadId === legal),
    'the queued member starts once one ends'
  );
  assert.equal(huddles.members(huddleId).find((member) => member.threadId === legal)!.status, 'running');
  assert.equal(huddles.members(huddleId).find((member) => member.threadId === researcher)!.status, 'queued');
});

test('while the huddle is ending, members wrap up within the same limit: the rest wait and start as others finish', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('finance'), hat('legal'), hat('researcher')]));
  const names = ['Critic', 'CFO', 'Legal', 'Researcher'];
  // Every member takes its first turn and goes idle.
  for (let i = 0; i < 4; i++) {
    for (const name of names) {
      if (huddles.member(memberOf(name))!.status === 'running') {
        service.onTurnEnd(memberOf(name));
      }
    }
  }

  assert.ok(names.every((name) => huddles.member(memberOf(name))!.status === 'idle'));
  runs.starts = [];
  service.end(huddles.active(parent.id)!.id);
  const wraps = () => (runs.starts as [string, string][]).filter(([, text]) => text.includes('Wrapping up'));
  assert.equal(wraps().length, 2, 'only two run at once');
  const running = () => names.filter((name) => huddles.member(memberOf(name))!.status === 'running');
  assert.equal(running().length, 2);
  service.onTurnEnd(memberOf(running()[0]));
  assert.equal(wraps().length, 3, 'a finished one frees a place for the next');
  assert.equal(running().length, 2);
});

test('a thread stops taking replies at its limit, and the facilitator is told once it is full', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const legal = memberOf('Legal');
  const critic = memberOf('Critic');
  service.onTurnEnd(critic);
  service.onTurnEnd(legal);
  const root = (await service.ask(critic, 'Legal', 'q1'));
  (await service.reply(legal, root.id, 'a1'));
  (await service.reply(critic, root.id, 'a2'));
  (await service.reply(legal, root.id, 'a3'));
  assert.equal(huddles.threadLength(root.id), 4);
  await assert.rejects(async () => service.reply(critic, root.id, 'a4'), /has reached its limit/);
  assert.equal(huddles.thread(root.id).length, 4);
  assert.ok(
    runs.starts.some(([threadId, text]) => threadId === parent.id && text.includes(`Thread ${root.id}`) && text.includes('is full')),
    'the facilitator was sent the full-thread notice'
  );
});

test('a changed thread limit applies to the next reply', async () => {
  let limit = 6;
  const { parent, runs, service, hat, memberOf } = await setup({ threadLimit: () => limit });
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const legal = memberOf('Legal');
  const critic = memberOf('Critic');
  service.onTurnEnd(critic);
  service.onTurnEnd(legal);
  const root = (await service.ask(critic, 'Legal', 'q1'));
  (await service.reply(legal, root.id, 'a1'));
  limit = 3;
  (await service.reply(critic, root.id, 'a2'));
  await assert.rejects(async () => service.reply(legal, root.id, 'a3'), /has reached its limit/);
  assert.ok(
    runs.starts.some(([threadId, text]) => threadId === parent.id && text.includes('is full')),
    'the facilitator was sent the full-thread notice'
  );
});

test('a changed depth limit applies to the next question', async () => {
  let limit = 1;
  const { parent, service, hat, memberOf } = await setup({ depthLimit: () => limit });
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const legal = memberOf('Legal');
  const critic = memberOf('Critic');
  service.onTurnEnd(critic);
  service.onTurnEnd(legal);
  (await service.ask(critic, 'Legal', 'q1'));
  service.inboxFor(legal);
  await assert.rejects(async () => service.ask(legal, 'Critic', 'q2'), /gone too deep/);
  limit = 2;
  (await service.ask(legal, 'Critic', 'q2'));
});

test('a question deeper than the limit is refused', async () => {
  const { parent, service, hat, memberOf } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const legal = memberOf('Legal');
  const critic = memberOf('Critic');
  service.onTurnEnd(critic);
  service.onTurnEnd(legal);
  for (let i = 0; i < 6; i++) {
    const from = i % 2 === 0 ? critic : legal;
    const to = i % 2 === 0 ? 'Legal' : 'Critic';
    (await service.ask(from, to, `step ${i + 1}`));
    service.inboxFor(i % 2 === 0 ? legal : critic); // the other member reads it and is now one step deeper
  }

  await assert.rejects(async () => service.ask(critic, 'Legal', 'step 7'), /gone too deep/);
});

test('a member cannot ask itself, and an unknown name lists the members', async () => {
  const { parent, service, hat, memberOf } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const critic = memberOf('Critic');
  await assert.rejects(async () => service.ask(critic, 'Critic', 'hi'), /cannot ask yourself/);
  await assert.rejects(async () => service.ask(critic, 'Nobody', 'hi'), /Members: Critic, Legal/);
});

test('a huddle cannot start twice in one chat, and each expert joins once', async () => {
  const { parent, service, hat } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic')]));
  await assert.rejects(() => service.start(parent.id, 'Again', [hat('legal')]), /already has a Huddle session/);
  await assert.rejects(() => service.addMember(parent.id, hat('critic')), /already in this Huddle session/);
});

test('ending waits for every member to report, then asks the facilitator for the summary and records it', async () => {
  const { parent, runs, service, hat, memberOf, huddles, summary } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const huddleId = huddles.active(parent.id)!.id;
  const critic = memberOf('Critic');
  const legal = memberOf('Legal');
  runs.starts = [];
  service.end(huddleId);
  assert.equal(huddles.get(huddleId)!.status, 'ending');
  assert.ok(runs.starts.some(([threadId, text]) => threadId === critic && text.includes('Wrapping up')));
  assert.ok(!runs.starts.some(([, text]) => text.includes('Write the summary')), 'no summary before the members report');
  (await service.done(critic, 'Checked.'));
  assert.ok(!runs.starts.some(([, text]) => text.includes('Write the summary')));
  (await service.done(legal, 'Checked too.'));
  // The huddle is closed first; only then is the main chat asked to summarize, and it is told what each expert reported.
  assert.equal(huddles.get(huddleId)!.status, 'ended');
  const ask = (runs.starts as [string, string][]).find(([threadId, text]) => threadId === parent.id && text.includes('Write the summary'));
  assert.ok(ask, 'the summary is asked for');
  assert.match(ask![1], /- Critic: Checked\./);
  assert.match(ask![1], /- Legal: Checked too\./);
  assert.equal(huddles.get(huddleId)!.summary, '', 'not written yet');
  service.onTurnEnd(parent.id);
  assert.equal(huddles.get(huddleId)!.summary, summary.text);
});

test('a member finishing posts nothing to the chat, and only the facilitator is told', async () => {
  const { parent, runs, service, hat, memberOf, events } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const critic = memberOf('Critic');
  const legal = memberOf('Legal');
  runs.starts = [];
  events.length = 0;
  (await service.done(critic, 'The clause is missing.', 'blocked'));
  assert.ok(!events.some(({ ev }) => ev.type === 'huddle_post'), 'nothing is shown in the chat');
  assert.ok(!runs.starts.some(([threadId]) => threadId === legal), 'the other member is not woken');
  const told = (runs.starts as [string, string][]).find(([threadId]) => threadId === parent.id);
  assert.match(told![1], /\[Huddle\] Critic is blocked \(not shown in the chat\): The clause is missing\./);
  // A member who joins later reads the floor, which does not hold the notice.
  (await service.addMember(parent.id, hat('designer')));
  assert.ok(!runs.starts.some(([threadId, text]) => threadId === memberOf('Designer') && text.includes('The clause is missing.')));
});

test('a main chat that is still busy when the huddle closes is asked for the summary when its run ends', async () => {
  const { parent, runs, service, hat, memberOf, huddles, summary } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic')]));
  const huddleId = huddles.active(parent.id)!.id;
  const critic = memberOf('Critic');
  runs.busy.add(parent.id);
  runs.starts = [];
  service.end(huddleId);
  (await service.done(critic, 'Checked.'));
  assert.equal(huddles.get(huddleId)!.status, 'ended');
  assert.ok(!runs.starts.some(([startedThreadId]) => startedThreadId === parent.id), 'not started over its running turn');
  runs.busy.delete(parent.id);
  service.onTurnEnd(parent.id);
  assert.ok(runs.starts.some(([threadId, text]) => threadId === parent.id && text.includes('- Critic: Checked.')));
  service.onTurnEnd(parent.id);
  assert.equal(huddles.get(huddleId)!.summary, summary.text);
});

test('stopping pauses the huddle, stops running members and writes no summary', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const huddleId = huddles.active(parent.id)!.id;
  const critic = memberOf('Critic');
  const legal = memberOf('Legal');
  runs.starts = [];
  service.stopAll(huddleId);
  assert.equal(huddles.get(huddleId)!.status, 'paused');
  assert.deepEqual(runs.stops.sort(), [critic, legal].sort());
  assert.ok(!runs.starts.some(([, text]) => text.includes('Write the summary')));
});

test('resuming a pause restarts the members that were stopped, and only them', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const huddleId = huddles.active(parent.id)!.id;
  const critic = memberOf('Critic');
  service.stopAll(huddleId);
  runs.starts = [];
  service.resume(huddleId);
  assert.equal(huddles.get(huddleId)!.status, 'running');
  assert.ok(runs.starts.some(([threadId, text]) => threadId === critic && text.includes('Resumed. Continue where you stopped.')));
  assert.equal(runs.starts.filter(([, text]) => text.includes('Resumed.')).length, 2);
});

for (const how of ['resume', 'end', 'forceStop'] as const) {
  test(`with two paused huddles, ${how} on one still lets the other's members go on`, async () => {
    const { threads, parent, runs, service, hat, huddles } = await setup();
    const other = (await threads.create(null, 'm', { title: 'Other chat' }));
    (await service.start(parent.id, 'Review', [hat('critic')]));
    (await service.start(other.id, 'Plan', [hat('legal')]));
    service.recover(); // the app was restarted: both are paused
    const [first, second] = [huddles.active(parent.id)!.id, huddles.active(other.id)!.id];
    if (how === 'end') {
      service.end(first);
    } else {
      service[how](first);
    }

    runs.starts = [];
    service.resume(second);
    const legal = huddles.members(second)[0].threadId;
    assert.deepEqual(
      runs.starts.filter(([, text]) => text.includes('Resumed.')).map(([threadId]) => threadId),
      [legal]
    );
  });
}

test('removing the last member ends the huddle', async () => {
  const { parent, service, hat, huddles, summary } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic')]));
  const huddleId = huddles.active(parent.id)!.id;
  (await service.remove(parent.id, 'Critic'));
  assert.ok(huddles.get(huddleId)!.status === 'ending' || huddles.get(huddleId)!.status === 'ended');
  service.onTurnEnd(parent.id);
  assert.equal(huddles.get(huddleId)!.status, 'ended');
  assert.equal(huddles.get(huddleId)!.summary, summary.text);
});

test("the window hears the huddle state, the members' messages, and what a member is doing", async () => {
  const { parent, service, hat, memberOf, events } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const states = events.filter((e) => e.ev.type === 'huddle_state');
  assert.ok(states.length > 0);
  const last = states[states.length - 1].ev.huddle as unknown as { status: string; members: { name: string; initials: string }[] };
  assert.equal(last.status, 'running');
  assert.deepEqual(
    last.members.map((member) => [member.name, member.initials]),
    [
      ['Critic', 'Cr'],
      ['Legal', 'L']
    ]
  );
  const critic = memberOf('Critic');
  const legal = memberOf('Legal');
  (await service.ask(critic, 'Legal', 'Is it binding?'));
  const post = events.find((e) => e.ev.type === 'huddle_post')!;
  assert.equal(post.threadId, parent.id);
  assert.equal(post.ev.name, 'Critic');
  assert.deepEqual(post.ev.mentions, ['Legal']);
  service.onEvent(legal, { type: 'tool_start', ns: [], call: { id: 'c1', name: 'huddle_ask', args: { member: 'Critic' } } } as never);
  const after = events.filter((e) => e.ev.type === 'huddle_state').pop()!.ev.huddle as unknown as { members: { name: string; doing: string }[] };
  assert.equal(after.members.find((member) => member.name === 'Legal')!.doing, 'Waiting on Critic');
});

test('the window reads the huddle, its member names, and can speak to one member', async () => {
  const { parent, service, hat, memberOf, runs } = await setup();
  assert.equal(service.info(parent.id), null);
  (await service.start(parent.id, 'Review', [hat('critic')]));
  const threadInfo = service.info(parent.id)!;
  assert.equal(threadInfo.status, 'running');
  assert.deepEqual(
    threadInfo.members.map((member) => member.name),
    ['Critic']
  );
  const critic = memberOf('Critic');
  assert.deepEqual(service.memberNames(parent.id), { [critic]: 'Critic' });
  runs.starts = [];
  service.tell(parent.id, 'Critic', 'Focus on the price.');
  assert.ok(runs.starts.some(([startedId, text]) => startedId === critic && text.includes('[Huddle] The user says to you:\nFocus on the price.')));
});

test('the facilitator-only setup sends a question to the facilitator, not the member', async () => {
  const { db, threads } = openStores();
  const parent = (await threads.create(null, 'm', { title: 'Chat' }));
  const huddles = newHuddleStore(db);
  const started: string[] = [];
  const service = new HuddleService(
    {
      huddles,
      threads,
      artifacts: { list: async () => [] },
      comments: { add: async () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: async () => undefined, list: async () => [] },
      runs: { start: (threadId) => void started.push(threadId), stop: () => undefined, isBusy: () => false },
      usage: () => 0,
      personaName: () => 'Pengy'
    },
    { directThreads: false, blindRound: true, threadLimit: 4 }
  );
  (await service.start(parent.id, 'Review', [PRESET_HATS.find((hat) => hat.id === 'critic')!.id, PRESET_HATS.find((hat) => hat.id === 'legal')!.id]));
  const critic = huddles.memberByName(huddles.active(parent.id)!.id, 'Critic')!.threadId;
  const legal = huddles.memberByName(huddles.active(parent.id)!.id, 'Legal')!.threadId;
  started.length = 0;
  (await service.ask(critic, 'Legal', 'Is it binding?'));
  assert.ok(!started.includes(legal), 'Legal is not woken directly');
  assert.ok(started.includes(parent.id), 'the facilitator hears it');
  assert.ok(huddles.floor(huddles.active(parent.id)!.id).some((message) => message.body.includes('wants to ask Legal: Is it binding?')));
});

test('with the blind round off, a member joining later gets the floor so far in its brief', async () => {
  const { db, threads } = openStores();
  const parent = (await threads.create(null, 'm', { title: 'Chat' }));
  const huddles = newHuddleStore(db);
  const started: [string, string][] = [];
  const service = new HuddleService(
    {
      huddles,
      threads,
      artifacts: { list: async () => [] },
      comments: { add: async () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: async () => undefined, list: async () => [] },
      runs: { start: (threadId, text) => void started.push([threadId, text]), stop: () => undefined, isBusy: () => false },
      usage: () => 0,
      personaName: () => 'Pengy'
    },
    { directThreads: true, blindRound: false, threadLimit: 4 }
  );
  (await service.start(parent.id, 'Review', [PRESET_HATS.find((hat) => hat.id === 'critic')!.id]));
  const critic = huddles.memberByName(huddles.active(parent.id)!.id, 'Critic')!.threadId;
  service.post(critic, 'My first take.');
  (await service.addMember(parent.id, PRESET_HATS.find((hat) => hat.id === 'legal')!.id));
  const legal = huddles.memberByName(huddles.active(parent.id)!.id, 'Legal')!.threadId;
  assert.ok(started.some(([threadId, text]) => threadId === legal && text.includes('So far:') && text.includes('My first take.')));
});

test('while the huddle is ending, members cannot wake each other, and a finished run does not start again', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review the price', [hat('critic'), hat('legal')]));
  const critic = memberOf('Critic');
  const legal = memberOf('Legal');
  service.onTurnEnd(critic);
  service.onTurnEnd(legal);
  service.end(huddles.active(parent.id)!.id);
  runs.starts = [];
  // Critic answers the wrap-up request while asking Legal something: Legal must not be woken for it.
  (await service.ask(critic, 'Legal', 'One more thing?'));
  assert.equal(runs.starts.filter(([threadId]) => threadId === legal).length, 0);
  // Critic's run ends with nothing reported: it is finished, not restarted.
  service.onTurnEnd(critic);
  assert.equal(huddles.member(critic)!.status, 'done');
  assert.equal(runs.starts.filter(([threadId]) => threadId === critic).length, 0);
});

test('a huddle the last session left running is paused at start-up, and its working members are idle', async () => {
  const { parent, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review the price', [hat('critic')]));
  const critic = memberOf('Critic');
  assert.equal(huddles.member(critic)!.status, 'running');
  service.recover();
  assert.equal(huddles.active(parent.id)!.status, 'paused');
  assert.equal(huddles.member(critic)!.status, 'idle');
});

test('force stop stops every run, asks for no summary and ends the huddle at once', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review the price', [hat('critic'), hat('legal')]));
  const critic = memberOf('Critic');
  const legal = memberOf('Legal');
  runs.busy.add(critic).add(parent.id);
  runs.starts = [];
  service.end(huddles.active(parent.id)!.id);
  const id = huddles.active(parent.id)!.id;
  service.forceStop(id);
  assert.equal(huddles.get(id)!.status, 'ended');
  assert.ok(runs.stops.includes(critic) && runs.stops.includes(parent.id));
  assert.equal(huddles.member(legal)!.status, 'blocked');
  assert.ok(!runs.starts.some(([, text]) => /write the summary/i.test(text)), 'no summary is requested');
});

test('while the huddle is ending, the user can still speak to a member and it answers', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review the price', [hat('critic'), hat('legal')]));
  const critic = memberOf('Critic');
  service.onTurnEnd(critic);
  service.end(huddles.active(parent.id)!.id);
  runs.starts = [];
  service.tell(parent.id, 'Critic', 'What did you mean?');
  assert.ok(runs.starts.some(([threadId, text]) => threadId === critic && /What did you mean/.test(text)));
});

test('a model call is refused once the huddle has used its budget, even mid-run, and the huddle pauses', async () => {
  const { parent, service, hat, memberOf, huddles, spent } = await setup();
  const huddle = (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const legal = memberOf('Legal');
  const critic = memberOf('Critic');
  huddles.setBudget(huddle.id, 1_000_000);
  assert.equal(service.overBudget(legal), false);
  spent.n = 1_000_000;
  assert.equal(service.overBudget(legal), true, 'the call that finds the budget spent is refused');
  assert.equal(huddles.get(huddle.id)!.status, 'paused');
  assert.equal(service.overBudget(critic), true, 'a member still mid-step is refused too');
  assert.equal(service.overBudget(parent.id), true, 'and so is the facilitator');
  service.keepGoing(huddle.id);
  spent.n = 0;
  assert.equal(service.overBudget(legal), false, 'after Keep going the calls run again');
});

test('Keep going adds a step on top of what is used, and removing the limit stops the pauses for that huddle', async () => {
  const { parent, service, hat, memberOf, huddles, spent } = await setup();
  const huddle = (await service.start(parent.id, 'Review', [hat('critic')]));
  const critic = memberOf('Critic');
  huddles.setBudget(huddle.id, 1_000_000);
  spent.n = 2_500_000;
  assert.equal(service.overBudget(critic), true);
  service.keepGoing(huddle.id);
  assert.equal(huddles.get(huddle.id)!.budgetTokens, 3_500_000);
  assert.equal(service.overBudget(critic), false);
  spent.n = 4_000_000;
  assert.equal(service.overBudget(critic), true);
  service.removeLimit(huddle.id);
  assert.equal(huddles.get(huddle.id)!.status, 'running');
  assert.equal(huddles.get(huddle.id)!.budgetTokens, 0);
  assert.equal(service.overBudget(critic), false);
});

test('the user speaking to an expert reaches that expert alone, and its answer goes to the user without waking the facilitator', async () => {
  const { parent, runs, service, hat, memberOf, huddles, events } = await setup();
  const recorded: string[] = [];
  (service as unknown as { d: { recordUser?: (threadId: string, text: string) => void } }).d.recordUser = (_t, text) => void recorded.push(text);
  (await service.start(parent.id, 'Review the price', [hat('critic'), hat('legal')]));
  const critic = memberOf('Critic');
  service.onTurnEnd(critic);
  service.onTurnEnd(memberOf('Legal'));
  runs.starts = [];
  service.say(parent.id, ['Critic'], '@Critic is the price fair?');
  // The user's words are their own chat bubble, not also a huddle message drawn as an expert's.
  assert.ok(!events.some((e) => e.ev.type === 'huddle_post'));
  assert.deepEqual(recorded, ['@Critic is the price fair?']);
  assert.deepEqual(
    runs.starts.map(([threadId]) => threadId),
    [critic]
  );
  assert.match(runs.starts[0][1], /says to you:\n@Critic is the price fair\?\nHow to answer: call the huddle_post tool yourself/);
  runs.starts = [];
  events.length = 0;
  service.post(critic, 'Yes, it is fair.');
  // Shown in the chat, nobody woken, and the facilitator finds it waiting when it next runs.
  assert.ok(events.some((e) => e.ev.type === 'huddle_post'));
  assert.deepEqual(runs.starts, []);
  assert.ok(huddles.hasInbox(parent.id));
  // The next post is an ordinary one again: it reaches the facilitator.
  service.post(critic, 'One more thing.');
  assert.deepEqual(
    (runs.starts as [string, string][]).map(([threadId]) => threadId),
    [parent.id]
  );
});

test('the moderator can route a message to one expert, and what reaches the moderator carries a reminder to speak only when it adds value', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const legal = memberOf('Legal');
  const critic = memberOf('Critic');
  service.onTurnEnd(critic);
  service.onTurnEnd(legal);
  runs.starts = [];
  (await service.direct(parent.id, 'Legal', 'Please check the clause the user asked about.'));
  assert.deepEqual(
    (runs.starts as [string, string][]).map(([threadId]) => threadId),
    [legal]
  );
  assert.match(runs.starts[0][1], /^\[Huddle\] Private message from Pengy, the facilitator \(not shown in the Huddle chat\):\nPlease check the clause/);
  await assert.rejects(() => service.direct(parent.id, 'Nobody', 'hi'), /no member named/);
  // A post to the floor wakes the moderator, with the reminder after it.
  runs.starts = [];
  service.post(critic, 'The price looks high.');
  const woke = (runs.starts as [string, string][]).find(([threadId]) => threadId === parent.id);
  assert.ok(
    woke &&
      woke[1].includes('Critic posted in the Huddle chat:') &&
      !woke[1].includes('How to answer:') &&
      woke[1].includes('You are the moderator.') &&
      woke[1].includes('Your default reply is exactly [silent]')
  );
  assert.ok(huddles.active(parent.id));
});

test('the facilitator cannot end a huddle before every expert has weighed in', async () => {
  const { parent, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const huddleId = huddles.active(parent.id)!.id;
  assert.throws(() => service.endFor(parent.id), /Critic, Legal have not weighed in/);
  service.post(memberOf('Critic'), 'The price looks high.');
  assert.throws(() => service.endFor(parent.id), /Legal has not weighed in/);
  (await service.done(memberOf('Legal'), 'Nothing to add.'));
  service.endFor(parent.id);
  assert.equal(huddles.get(huddleId)!.status === 'ending' || huddles.get(huddleId)!.status === 'ended', true);
});

test('an expert left out of first_take stays on call: no run until called, brief kept, and it is not asked to wrap up', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')], { firstTake: ['critic'] }));
  const critic = memberOf('Critic');
  const legal = memberOf('Legal');
  assert.ok(runs.starts.some(([threadId]) => threadId === critic));
  assert.ok(!runs.starts.some(([threadId]) => threadId === legal), 'Legal is not started');
  assert.deepEqual(service.onCallNames(parent.id), ['Legal']);
  // Called: it gets its brief and the call in one run.
  (await service.direct(parent.id, 'Legal', 'The draft is ready.'));
  const run = (runs.starts as [string, string][]).find(([threadId]) => threadId === legal)!;
  assert.match(run[1], /You are on call/);
  assert.match(run[1], /The draft is ready\./);
  assert.deepEqual(service.onCallNames(parent.id), []);
  await assert.rejects(() => service.start(parent.id, 'x', ['critic'], { firstTake: [] }), /already has a Huddle session/);
  assert.ok(huddles.active(parent.id));
});

test('ending does not wake an expert that was never called', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')], { firstTake: ['critic'] }));
  const huddleId = huddles.active(parent.id)!.id;
  service.post(memberOf('Critic'), 'Done thinking.');
  runs.starts = [];
  service.endFor(parent.id);
  assert.ok(!runs.starts.some(([threadId]) => threadId === memberOf('Legal')));
  assert.equal(huddles.member(memberOf('Legal'))!.status, 'done');
  (await service.done(memberOf('Critic'), 'ok'));
  assert.equal(huddles.get(huddleId)!.status, 'ended');
});

test('a huddle with an unlimited budget (0) never pauses for tokens', async () => {
  const { parent, service, hat, memberOf, huddles, spent } = await setup();
  const huddle = (await service.start(parent.id, 'Review', [hat('critic')]));
  huddles.setBudget(huddle.id, 0);
  spent.n = 900_000_000;
  assert.equal(service.overBudget(memberOf('Critic')), false);
  assert.equal(huddles.get(huddle.id)!.status, 'running');
});

test('a follow-up to an expert of a closed huddle is answered by that expert alone, with no new huddle', async () => {
  const { parent, runs, service, hat, memberOf, huddles, events } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const legal = memberOf('Legal');
  const huddle = huddles.active(parent.id)!;
  service.end(huddle.id);
  for (const member of huddles.members(huddle.id)) {
    service.onTurnEnd(member.threadId);
  }

  assert.equal(huddles.active(parent.id), undefined, 'the huddle is over');
  runs.starts = [];
  const recorded: string[] = [];
  (service as unknown as { d: { recordUser?: (threadId: string, message: string) => void } }).d.recordUser = (_t, message) => recorded.push(message);
  assert.equal((await service.consult(parent.id, hat('legal'), 'Is this in Indonesia?')), true);
  assert.equal(runs.starts.length, 1, 'only the expert runs: the facilitator is not woken');
  assert.equal(runs.starts[0][0], legal);
  assert.match(runs.starts[0][1], /answering a follow-up on your own/);
  assert.match(runs.starts[0][1], /Is this in Indonesia\?/);
  assert.match(runs.starts[0][1], /do not edit them/);
  assert.deepEqual(recorded, ['Is this in Indonesia?']);
  assert.equal(huddles.active(parent.id), undefined, 'no new huddle started');
  assert.equal(events.filter((e) => e.ev.type === 'huddle_marker' && (e.ev as { at?: string }).at === 'start').length, 1, 'no second start marker');
});

test('a question is not a consult when there is no such expert, or a huddle is running', async () => {
  const { parent, runs, service, hat } = await setup();
  assert.equal((await service.consult(parent.id, 'nobody', 'hello?')), false, 'no such expert');
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  runs.starts = [];
  assert.equal((await service.consult(parent.id, hat('legal'), 'hello?')), false, 'a running huddle takes it the usual way');
  assert.equal(runs.starts.length, 0);
});

test('an expert answering a follow-up after its huddle closed can read and answer, and has no tool that changes a document', async () => {
  const { CONSULT_TOOLS } = await import('../../../contrib/huddle/common/hats');
  for (const toolName of ['artifact_read', 'artifact_comments', 'artifact_comment_reply', 'huddle_post', 'web_search', 'huddle_suggest']) {
    assert.ok((CONSULT_TOOLS as readonly string[]).includes(toolName), toolName);
  }

  for (const toolName of [
    'artifact_edit',
    'artifact_create',
    'artifact_comment_add',
    'artifact_comment_resolve',
    'artifact_section',
    'flow_patch',
    'office_replace',
    'office_xlsx_write',
    'huddle_done'
  ]) {
    assert.ok(!(CONSULT_TOOLS as readonly string[]).includes(toolName), toolName);
  }
});

test('a question to an expert the chat never had seats it quietly: no huddle, no marker, and it is the same expert next time', async () => {
  const { parent, runs, service, hat, huddles, events } = await setup();
  assert.equal((await service.consult(parent.id, hat('legal'), 'Is this in Indonesia?')), true);
  assert.equal(runs.starts.length, 1);
  const first = runs.starts[0][0];
  assert.match(runs.starts[0][1], /answering a follow-up on your own/);
  assert.equal(huddles.active(parent.id), undefined);
  assert.equal(events.filter((e) => e.ev.type === 'huddle_marker').length, 0, 'nothing shows in the chat');
  service.onTurnEnd(first);
  assert.equal((await service.consult(parent.id, hat('legal'), 'And Malaysia?')), true);
  assert.equal(runs.starts[1][0], first, 'the same thread answers again');
});

test('the expert a user asked stays the one they are talking to until a huddle starts or they stop', async () => {
  const { parent, runs, service, hat, huddles } = await setup();
  assert.equal(service.focusOf(parent.id), null);
  (await service.consult(parent.id, hat('legal'), 'Is this in Indonesia?'));
  assert.deepEqual(service.focusOf(parent.id), { hatId: hat('legal'), name: 'Legal' });
  (await service.consult(parent.id, hat('critic'), 'And you?'));
  assert.equal(service.focusOf(parent.id)!.hatId, hat('critic'), 'a question to another expert moves it');
  service.clearFocus(parent.id);
  assert.equal(service.focusOf(parent.id), null);
  (await service.consult(parent.id, hat('legal'), 'again'));
  runs.starts = [];
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  assert.equal(huddles.focus(parent.id), null, 'a huddle takes over');
});

test('a second question while the expert is still answering waits and goes in when the answer is done', async () => {
  const { parent, runs, service, hat } = await setup();
  (await service.consult(parent.id, hat('legal'), 'First?'));
  const legal = runs.starts[0][0];
  runs.busy.add(legal);
  (await service.consult(parent.id, hat('legal'), 'Second?'));
  (await service.consult(parent.id, hat('legal'), 'Third?'));
  assert.equal(runs.starts.length, 1, 'nothing is started on top of the running answer');
  runs.busy.delete(legal);
  service.onTurnEnd(legal);
  assert.equal(runs.starts.length, 2);
  assert.equal(runs.starts[1][0], legal);
  assert.match(runs.starts[1][1], /Second\?\n\nThird\?/);
});

test('a message with no @ to the expert the user is talking to is marked "Reply to" that expert; one that names it is not', async () => {
  const { parent, service, hat } = await setup();
  const repliedTo: (string | undefined)[] = [];
  (service as unknown as { d: { recordUser?: (threadId: string, message: string, to?: string) => void } }).d.recordUser = (_t, _x, to) => {
    repliedTo.push(to);
  };

  (await service.consult(parent.id, hat('legal'), '@Legal is this in Indonesia?'));
  (await service.consult(parent.id, hat('legal'), 'and Malaysia?'));
  (await service.consult(parent.id, hat('critic'), 'hey @Critic, thoughts?'));
  assert.deepEqual(repliedTo, [undefined, 'Legal', undefined]);
});

test('an expert answering a follow-up can ask the facilitator to propose a huddle; the facilitator waits if it is busy; a running member cannot', async () => {
  const { parent, runs, service, hat, memberOf } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const running = memberOf('Legal');
  assert.throws(() => service.suggest(running, 't', 'g', ['Critic']), /Only an expert answering a follow-up/);
  service.end(service['d'].huddles.active(parent.id)!.id);
  for (const threadId of [memberOf('Critic'), running]) {
    service.onTurnEnd(threadId);
  }

  runs.starts = [];
  (await service.consult(parent.id, hat('legal'), 'bring in the others'));
  const legal = runs.starts[0][0];
  runs.starts = [];
  service.suggest(legal, 'SEA expansion review', 'Settle the market order', ['Critic', 'Legal']);
  assert.equal(runs.starts.length, 1);
  assert.equal(runs.starts[0][0], parent.id, 'the facilitator is woken');
  assert.match(
    runs.starts[0][1],
    /Legal, who the user is talking to, suggests a Huddle session\. Title: SEA expansion review\. Goal: Settle the market order\. Experts it wants: Critic, Legal/
  );
  runs.busy.add(parent.id);
  runs.starts = [];
  service.suggest(legal, 'Again', 'g', ['Critic']);
  assert.equal(runs.starts.length, 0, 'nothing is started on top of its run');
  runs.busy.delete(parent.id);
  service.onTurnEnd(parent.id);
  assert.equal(runs.starts[0][0], parent.id);
  assert.match(runs.starts[0][1], /Title: Again/);
});

test('an expert the user asked is "replying" until its first message or the end of its run, and the line empties when nobody is left', async () => {
  const { parent, runs, service, hat, huddles, events } = await setup();
  const lastNames = () => [...events].reverse().find((e) => e.ev.type === 'huddle_replying')?.ev.names as string[];
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal'), hat('finance')]));
  const memberThread = (memberName: string) => huddles.memberByName(huddles.active(parent.id)!.id, memberName)!.threadId;
  service.say(parent.id, ['Legal', 'Critic'], '@Legal @Critic thoughts?');
  assert.deepEqual(lastNames(), ['Legal', 'Critic'], 'in the order asked');
  assert.deepEqual(service.replyingNames(parent.id), ['Legal', 'Critic']);
  service.post(memberThread('Legal'), 'Looking into it.');
  assert.deepEqual(lastNames(), ['Critic'], 'an expert drops out on its first message');
  service.post(memberThread('CFO'), 'Unasked, it posts too.');
  assert.deepEqual(lastNames(), ['Critic'], 'an expert the user did not ask changes nothing');
  service.onTurnEnd(memberThread('Critic'));
  assert.deepEqual(lastNames(), [], 'a run that ends with no reply clears it');
  void runs;
});

test('a question that waits for a busy expert keeps the line up after the first answer', async () => {
  const { parent, runs, service, hat, events } = await setup();
  const lastNames = () => [...events].reverse().find((e) => e.ev.type === 'huddle_replying')?.ev.names as string[];
  (await service.consult(parent.id, hat('legal'), 'First?'));
  const legal = runs.starts[0][0];
  runs.busy.add(legal);
  (await service.consult(parent.id, hat('legal'), 'Second?'));
  service.post(legal, 'Answer to the first.');
  assert.deepEqual(lastNames(), ['Legal'], 'the second question is still waiting for its reply');
  runs.busy.delete(legal);
  service.onTurnEnd(legal);
  service.post(legal, 'Answer to the second.');
  assert.deepEqual(lastNames(), []);
});

test('switching to another expert in follow-up chat passes the missed exchange as context, and consecutive turns do not repeat it', async () => {
  const { db, threads } = openStores();
  const parent = (await threads.create(null, 'm', { title: 'Chat' }));
  const runs = new FakeRuns();
  const huddles = newHuddleStore(db);
  const transcript: ThreadItem[] = [];
  const service = new HuddleService({
    huddles,
    threads,
    artifacts: { list: async () => [] },
    comments: { add: async () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: async () => undefined, list: async () => [] },
    runs,
    usage: () => 0,
    personaName: () => 'Pengy',
    recordUser: (_t, text, replyTo) => transcript.push({ kind: 'user', text, quiet: true, ...(replyTo ? { replyTo } : {}), at: Date.now() }),
    transcriptOf: () => transcript,
    emit: (_t, ev) => {
      if (ev.type === 'huddle_post' || ev.type === 'huddle_marker') {
        transcript.push({ kind: 'event', event: toFeatureEvent(ev), at: Date.now() });
      }
    }
  });
  const hat = (id: string) => PRESET_HATS.find((preset) => preset.id === id)!.id;
  (await service.start(parent.id, 'Review EU notice', [hat('legal'), hat('critic')]));
  const huddleId = huddles.active(parent.id)!.id;
  const legal = huddles.memberByName(huddleId, 'Legal')!.threadId;
  const critic = huddles.memberByName(huddleId, 'Critic')!.threadId;
  service.end(huddleId);
  service.onTurnEnd(legal);
  service.onTurnEnd(critic);

  runs.starts = [];
  (await service.consult(parent.id, hat('legal'), 'What about Indonesia, would the same verdict apply?'));
  service.post(legal, 'Same verdict under Indonesia KUP and PDP Law.');
  service.onTurnEnd(legal);

  runs.starts = [];
  (await service.consult(parent.id, hat('critic'), '@Critic what about from your perspective?'));
  assert.equal(runs.starts.length, 1);
  assert.equal(runs.starts[0][0], critic);
  assert.match(runs.starts[0][1], /Recent chat since you last spoke/);
  assert.match(runs.starts[0][1], /What about Indonesia/);
  assert.match(runs.starts[0][1], /Indonesia KUP and PDP Law/);

  // Critic replies; a consecutive question to Critic needs no catch-up block.
  service.post(critic, 'In Indonesia the trust downside is even sharper.');
  service.onTurnEnd(critic);
  runs.starts = [];
  (await service.consult(parent.id, hat('critic'), 'What should the first 72 hours look like?'));
  assert.doesNotMatch(runs.starts[0][1], /Recent chat since you last spoke/);

  // When the user returns to the facilitator, it gets the expert follow-up catch-up note.
  transcript.push({ kind: 'user', text: 'Update the brief with Indonesia.', at: Date.now() });
  const note = service.facilitatorCatchUp(parent.id);
  assert.ok(note);
  assert.match(note, /Indonesia KUP and PDP Law/);
  assert.match(note, /trust downside is even sharper/);
});

test('mid-huddle @mentions pass missed exchanges once a member has taken its blind first take', async () => {
  const { db, threads } = openStores();
  const parent = (await threads.create(null, 'm', { title: 'Chat' }));
  const runs = new FakeRuns();
  const huddles = newHuddleStore(db);
  const transcript: ThreadItem[] = [];
  const service = new HuddleService({
    huddles,
    threads,
    artifacts: { list: async () => [] },
    comments: { add: async () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: async () => undefined, list: async () => [] },
    runs,
    usage: () => 0,
    personaName: () => 'Pengy',
    recordUser: (_t, text, replyTo) => transcript.push({ kind: 'user', text, quiet: true, ...(replyTo ? { replyTo } : {}), at: Date.now() }),
    transcriptOf: () => transcript,
    emit: (_t, ev) => {
      if (ev.type === 'huddle_post' || ev.type === 'huddle_marker') {
        transcript.push({ kind: 'event', event: toFeatureEvent(ev), at: Date.now() });
      }
    }
  });
  const hat = (id: string) => PRESET_HATS.find((preset) => preset.id === id)!.id;
  (await service.start(parent.id, 'Review EU notice', [hat('legal'), hat('critic')]));
  const huddleId = huddles.active(parent.id)!.id;
  const legal = huddles.memberByName(huddleId, 'Legal')!.threadId;
  const critic = huddles.memberByName(huddleId, 'Critic')!.threadId;
  // Both finish their blind first takes.
  service.post(legal, 'EU legal take.');
  service.post(critic, 'EU critic take.');
  service.onTurnEnd(legal);
  service.onTurnEnd(critic);

  // User talks to Legal about Indonesia, then mentions Critic.
  service.say(parent.id, ['Legal'], '@Legal what about Indonesia?');
  service.post(legal, 'Indonesia KUP applies.');
  service.onTurnEnd(legal);

  runs.starts = [];
  service.say(parent.id, ['Critic'], '@Critic what about from your perspective?');
  assert.equal(runs.starts.length, 1);
  assert.equal(runs.starts[0][0], critic);
  assert.match(runs.starts[0][1], /Recent chat since you last spoke/);
  assert.match(runs.starts[0][1], /@Legal what about Indonesia\?/);
  assert.match(runs.starts[0][1], /Indonesia KUP applies\./);
});

/** A huddle of Critic and Legal with both first runs over, so that nothing is running. */
async function quietHuddle() {
  const context = await setup();
  const { parent, runs, service, hat, memberOf, huddles } = context;
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const huddleId = huddles.active(parent.id)!.id;
  const critic = memberOf('Critic');
  const legal = memberOf('Legal');
  service.onTurnEnd(critic);
  service.onTurnEnd(legal);
  service.inboxFor(parent.id);
  runs.starts = [];

  return { ...context, huddleId, critic, legal };
}

const startsOf = (runs: FakeRuns, threadId: string) => runs.starts.filter(([started]) => started === threadId).map(([, text]) => text);

test('a member named with @ in a post is woken without being listed', async () => {
  const { runs, service, critic, legal } = await quietHuddle();
  service.post(critic, 'One flag for @Legal: the clause.');
  assert.equal(startsOf(runs, legal).length, 1);
});

test('posts that wake each other stop at the depth limit, and the facilitator still hears them', async () => {
  const { parent, runs, service, critic, legal } = await quietHuddle();
  const left: string[] = [];
  // The seventh post in the chain wakes nobody, so no eighth follows it.
  for (let i = 0; i < 7; i++) {
    const [from, to, name] = i % 2 === 0 ? [critic, legal, 'Legal'] : [legal, critic, 'Critic'];
    left.push(...service.post(from, `@${name} step ${i}`).notWoken);
    service.inboxFor(to); // it reads the message, and is now one step deeper
  }

  assert.deepEqual(left, ['Legal']);
  assert.ok(startsOf(runs, parent.id).some((text) => text.includes('step 6')));
});

test('after the last report the facilitator has one turn, and the huddle closes when it ends with nothing sent', async () => {
  const { parent, runs, service, huddles, huddleId, critic, legal } = await quietHuddle();
  (await service.done(critic, 'Checked.'));
  (await service.done(legal, 'Checked too.'));
  assert.equal(huddles.get(huddleId)!.status, 'running');
  assert.ok(startsOf(runs, parent.id).some((text) => text.includes('Every expert has now finished')));
  service.inboxFor(parent.id);
  service.onTurnEnd(parent.id);
  assert.equal(huddles.get(huddleId)!.status, 'ended');
  assert.ok(startsOf(runs, parent.id).some((text) => text.includes('Write the summary')));
});

test('a facilitator turn that failed or was stopped does not close the huddle', async () => {
  const { parent, service, huddles, huddleId, critic, legal } = await quietHuddle();
  (await service.done(critic, 'Checked.'));
  (await service.done(legal, 'Checked too.'));
  service.inboxFor(parent.id);
  service.onTurnEnd(parent.id, 'failed');
  service.onTurnEnd(parent.id, 'stopped');
  assert.equal(huddles.get(huddleId)!.status, 'running');
});

test('a facilitator that has not read the last report is woken instead of closing the huddle', async () => {
  const { parent, runs, service, huddles, huddleId, critic, legal } = await quietHuddle();
  runs.busy.add(parent.id);
  (await service.done(critic, 'Checked.'));
  (await service.done(legal, 'Checked too.'));
  runs.busy.delete(parent.id);
  service.onTurnEnd(parent.id);
  assert.equal(huddles.get(huddleId)!.status, 'running');
  assert.ok(startsOf(runs, parent.id).some((text) => text.includes('Every expert has now finished')));
});

test('an expert called back after the last report keeps the huddle open, and is done again when its run ends', async () => {
  const { parent, runs, service, huddles, huddleId, critic, legal } = await quietHuddle();
  (await service.done(critic, 'Checked.'));
  (await service.done(legal, 'Checked too.'));
  service.inboxFor(parent.id);
  (await service.direct(parent.id, 'Legal', 'Check the signature line.'));
  service.onTurnEnd(parent.id);
  assert.equal(huddles.get(huddleId)!.status, 'running');

  runs.starts = [];
  service.onTurnEnd(legal);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(huddles.member(legal)!.status, 'done');
  assert.ok(startsOf(runs, parent.id).some((text) => text.includes('Legal has finished')));
  service.inboxFor(parent.id);
  service.onTurnEnd(parent.id);
  assert.equal(huddles.get(huddleId)!.status, 'ended');
});

const firstTakeNotices = (huddles: HuddleStore, huddleId: string) =>
  huddles.floor(huddleId).filter((message) => message.body.includes('All first takes are in')).length;

test('the facilitator is told once when the last first take is posted, in the same turn as that post', async () => {
  const { parent, runs, service, hat, memberOf, huddles } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal'), hat('designer')], { firstTake: ['critic', 'legal'] }));
  const huddleId = huddles.active(parent.id)!.id;
  service.post(memberOf('Critic'), 'The price looks high.');
  assert.equal(firstTakeNotices(huddles, huddleId), 0);
  service.inboxFor(parent.id);
  runs.starts = [];
  service.post(memberOf('Legal'), 'The clause is fine.');
  const [turn] = startsOf(runs, parent.id);
  assert.match(turn, /The clause is fine\./);
  assert.match(turn, /All first takes are in/);
  service.post(memberOf('Legal'), 'One more thing.');
  assert.equal(firstTakeNotices(huddles, huddleId), 1);
});

test('an expert whose first run ends without a post does not hold up the first-take notice', async () => {
  const { huddles, huddleId } = await quietHuddle();
  assert.equal(firstTakeNotices(huddles, huddleId), 1);
});

/** A quiet huddle whose comments are stored for real, so that they can be routed and listed. */
async function commentedHuddle() {
  const context = await quietHuddle();
  const { service, parent } = context;
  const stored: { id: number; parentId: number | null; quote: string; body: string; author: string; resolved: boolean; createdAt: number }[] = [];
  (service as unknown as { d: { comments: { list: () => typeof stored } } }).d.comments.list = () => stored;
  const comment = (author: string, body: string, parentId: number | null = null, resolved = false) => {
    stored.push({ id: stored.length + 1, parentId, quote: parentId ? '' : 'the clause', body, author, resolved, createdAt: Date.now() });

    return stored.length;
  };

  /** The member writes a comment with its tool, as its run reports it. */
  const write = (member: string, text: string, parentId: number | null = null) => {
    const name = parentId ? 'artifact_comment_reply' : 'artifact_comment_add';
    service.onEvent(member, { type: 'tool_start', ns: [], call: { id: 'call', name, args: { text } } } as never);
    const id = comment(agentActor(member), text, parentId);
    service.onEvent(member, { type: 'tool_end', ns: [], id: 'call', name, output: '', error: false } as never);

    return id;
  };

  return { ...context, parentId: parent.id, comment, write };
}

test('an expert named with @ in a comment or a reply is woken to answer in that thread', async () => {
  const { runs, service, critic, legal, write } = await commentedHuddle();
  const root = write(critic, '@Legal is this binding?');
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(startsOf(runs, legal)[0], /Critic mentioned you in comment thread #1 on "the clause"[^]*artifact_comment_reply tool with id 1/);

  service.onTurnEnd(legal);
  service.onTurnEnd(critic);
  runs.starts = [];
  write(legal, '@Critic only if signed.', root);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(startsOf(runs, critic)[0], /comment thread #1 /);
});

test('a comment that names nobody wakes nobody', async () => {
  const { runs, critic, write } = await commentedHuddle();
  write(critic, 'This looks thin.');
  assert.deepEqual(runs.starts, []);
});

test('the last report lists the open comments the experts started, once', async () => {
  const { parent, runs, service, critic, legal, comment } = await commentedHuddle();
  comment(agentActor(critic), 'Is the price fair?');
  comment(agentActor(critic), 'Settled already.', null, true);
  comment('user', 'My own question.');
  (await service.done(critic, 'Checked.'));
  (await service.done(legal, 'Checked too.'));
  const [turn] = startsOf(runs, parent.id).filter((text) => text.includes('Every expert has now finished'));
  assert.match(turn, /- #1 on "the clause"\. Critic: Is the price fair\?/);
  assert.doesNotMatch(turn, /Settled already|My own question/);

  service.inboxFor(parent.id);
  (await service.direct(parent.id, 'Legal', 'Can you answer this?', { commentId: 1 }));
  assert.match(startsOf(runs, legal)[0], /Is the price fair\?\nHow to answer: call the artifact_comment_reply tool with id 1/);
  runs.starts = [];
  (await service.done(legal, 'Answered.'));
  assert.ok(!startsOf(runs, parent.id).some((text) => text.includes('Open comments')));
});

const rosterLines = (events: Awaited<Awaited<ReturnType<typeof setup>>>['events']) =>
  events.filter(({ ev }) => ev.type === 'huddle_roster').map(({ ev }) => `${ev.name} ${ev.change}`);

test('the chat hears of each expert who joins or leaves after the start, and there is no limit on how many', async () => {
  const { parent, service, events, huddles } = await setup();
  (await service.start(parent.id, 'Review', ['critic', 'legal', 'finance', 'researcher', 'editor']));
  assert.deepEqual(rosterLines(events), [], 'the start line already says who is in it');
  (await service.addMember(parent.id, 'designer'));
  (await service.remove(parent.id, 'Legal'));
  assert.deepEqual(rosterLines(events), ['Designer joined', 'Legal left']);
  assert.equal(huddles.members(huddles.active(parent.id)!.id).length, 5);
});

test('stopping a follow-up stops the expert, drops its queued questions and says so in the chat', async () => {
  const { parent, runs, service, hat, events } = await setup();
  (await service.consult(parent.id, hat('legal'), 'First?'));
  const legal = runs.starts[0][0];
  runs.busy.add(legal);
  (await service.consult(parent.id, hat('legal'), 'Second?'));

  service.stopFollowUp(parent.id);
  assert.deepEqual(runs.stops, [legal]);
  assert.deepEqual(service.replyingNames(parent.id), []);
  assert.deepEqual(
    events.filter((event) => event.ev.type === 'huddle_stopped').map((event) => event.ev.names),
    [['Legal']]
  );

  runs.busy.delete(legal);
  service.onTurnEnd(legal);
  assert.equal(runs.starts.length, 1, 'the queued question is not asked');
});

test('one expert of several can be stopped, and only from the chat it answers', async () => {
  const { parent, threads, runs, service, hat } = await setup();
  (await service.consult(parent.id, hat('legal'), 'First?'));
  (await service.consult(parent.id, hat('critic'), 'And you?'));
  const [legal, critic] = runs.starts.map(([threadId]) => threadId);
  const other = (await threads.create(null, 'm', { title: 'Other' }));

  service.stopFollowUp(other.id, legal);
  assert.deepEqual(runs.stops, []);

  service.stopFollowUp(parent.id, critic);
  assert.deepEqual(runs.stops, [critic]);
  assert.deepEqual(service.replyingNames(parent.id), ['Legal']);
});

test('stopping a follow-up does nothing while a Huddle session runs', async () => {
  const { parent, runs, service, hat } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));

  service.stopFollowUp(parent.id);
  assert.deepEqual(runs.stops, []);
});

test('a reply in a member thread is shown with the message it answers', async () => {
  const { parent, service, hat, memberOf, events } = await setup();
  (await service.start(parent.id, 'Review', [hat('critic'), hat('legal')]));
  const critic = memberOf('Critic');
  const legal = memberOf('Legal');

  const question = (await service.ask(critic, 'Legal', 'Is [[doc:3|the clause]]\nbinding?'));
  (await service.reply(legal, question.id, 'Yes, it is.'));
  (await service.reply(critic, question.id, 'Then we keep it.'));

  const posts = events.filter((event) => event.ev.type === 'huddle_post').map((event) => event.ev);
  assert.equal(posts[0].quote, undefined, 'a question answers nothing');
  assert.deepEqual(posts[0].mentions, ['Legal']);
  assert.deepEqual(posts[1].quote, { messageId: question.id, name: 'Critic', text: 'Is the clause binding?' });
  assert.deepEqual(posts[2].quote, { messageId: posts[1].messageId, name: 'Legal', text: 'Yes, it is.' });
});

test('a member’s post says which user message it answers: the latest it was handed, once', async () => {
  const said: ThreadItem[] = [];
  const { db, threads } = openStores();
  const parent = (await threads.create(null, 'm', { title: 'Chat' }));
  const runs = new FakeRuns();
  const events: { type: string; answers?: unknown }[] = [];
  const huddles = newHuddleStore(db);
  const service = new HuddleService({
    huddles,
    threads,
    artifacts: { list: async () => [] },
    comments: { add: async () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: async () => undefined, list: async () => [] },
    runs,
    usage: () => 0,
    personaName: () => 'Pengy',
    recordUser: (_, text) => void said.push({ kind: 'user', text, at: 0 }),
    transcriptOf: () => said,
    emit: (_, ev) => events.push(ev)
  });
  (await service.start(parent.id, 'Review the price', [PRESET_HATS.find((preset) => preset.id === 'critic')!.id]));
  const critic = huddles.memberByName(huddles.active(parent.id)!.id, 'Critic')!.threadId;
  service.onTurnEnd(critic);
  runs.busy.add(critic);
  service.say(parent.id, ['Critic'], '@Critic first');
  service.say(parent.id, ['Critic'], '@Critic second');
  service.inboxFor(critic);
  service.post(critic, 'Both answered.');
  service.post(critic, 'One more thing.');

  const posts = events.filter((ev) => ev.type === 'huddle_post');
  assert.deepEqual(
    posts.map((ev) => ev.answers),
    [1, undefined]
  );
});
