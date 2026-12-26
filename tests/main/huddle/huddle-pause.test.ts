import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../../support/stores';
import { HuddleService } from '../../../contrib/huddle/server/service';
import { newHuddleStore } from '../../support/huddle-db';

/** A huddle whose runs end the moment they are stopped, as one still being prepared does. `parallel` members may run at once. */
async function setup(parallel: number) {
  const { db, threads } = openStores();
  const chat = (await threads.create(null, 'm', { title: 'Chat' })).id;
  const huddles = newHuddleStore(db);
  const starts: { threadId: string; text: string }[] = [];
  const makeService = () => {
    const service: HuddleService = new HuddleService({
      huddles,
      threads,
      artifacts: { list: async () => [] },
      comments: { add: async () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: async () => undefined, list: async () => [] },
      runs: {
        start: (threadId, text) => void starts.push({ threadId, text }),
        stop: (threadId) => service.onTurnEnd(threadId),
        isBusy: () => false
      },
      usage: () => 0,
      personaName: () => 'Pengy',
      maxParallelAgents: () => parallel
    });

    return service;
  };

  const service = makeService();
  const huddleId = (await service.start(chat, 'Review', ['critic', 'legal'])).id;
  const memberOf = (name: string) => huddles.memberByName(huddleId, name)!;
  const startedFor = (name: string) => starts.filter((start) => start.threadId === memberOf(name).threadId).map((start) => start.text);

  return { chat, huddles, service, makeService, huddleId, starts, memberOf, startedFor };
}

test('pausing does not hand a stopped member’s place to the one waiting for it, which gets its turn after the resume', async () => {
  const { service, huddleId, huddles, starts, memberOf, startedFor } = await setup(1);
  assert.equal(memberOf('Legal').status, 'queued');
  starts.length = 0;
  service.stopAll(huddleId);
  assert.deepEqual(starts, []);
  assert.equal(huddles.get(huddleId)!.status, 'paused');

  service.resume(huddleId);
  assert.match(startedFor('Critic')[0], /Continue where you stopped/);
  service.onTurnEnd(memberOf('Critic').threadId);
  assert.equal(startedFor('Legal').length, 1);
});

test('what the user tells a member during a pause reaches it when the huddle resumes', async () => {
  const { chat, service, huddleId, starts, memberOf, startedFor } = await setup(2);
  service.onTurnEnd(memberOf('Legal').threadId); // it said its part and waits: the pause does not stop it
  service.stopAll(huddleId);
  starts.length = 0;
  service.tell(chat, 'Legal', 'Look at clause 4');
  assert.deepEqual(starts, []);
  service.resume(huddleId);
  assert.match(startedFor('Legal')[0], /Look at clause 4/);
});

test('a huddle paused when the app quit can go on after a restart', async () => {
  const { service, makeService, huddleId, starts, startedFor } = await setup(2);
  service.stopAll(huddleId);
  const restarted = makeService();
  restarted.recover();
  starts.length = 0;
  restarted.resume(huddleId);
  assert.match(startedFor('Critic')[0], /Continue where you stopped/);
  assert.match(startedFor('Legal')[0], /Continue where you stopped/);
});

test('a removed member does not start again when its run is stopped', async () => {
  const { chat, huddles, service, huddleId, starts, memberOf } = await setup(2);
  const { threadId } = memberOf('Legal');
  huddles.queue(threadId, huddles.post({ huddleId, from: 'user', to: threadId, rootId: null, artifactId: null, quote: '', body: 'late', depth: 0 }).id);
  starts.length = 0;
  (await service.remove(chat, 'Legal'));
  assert.deepEqual(starts, []);
  assert.equal(huddles.member(threadId)!.status, 'removed');
});
