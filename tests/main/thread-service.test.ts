import { toFeatureEvent } from '@mempengy/shared/features/huddle/common/events';
import { ChatHatStore, HatStore } from '@mempengy/features/huddle/server/hat-store';
import type { HuddleStore } from '@mempengy/features/huddle/server/store';
import { huddleThreadHooks } from '@mempengy/features/huddle/server/thread-hooks';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addSideChat, openStores, saverOn } from '../support/stores';
import { emptyCheckpoint } from '@langchain/langgraph';
import { SessionStore } from '@mempengy/core/sessions';
import { ThreadService, type ThreadDeps } from '@mempengy/core/thread-service';
import { huddleDbOf, newHuddleStore } from '../support/huddle-db';

async function setup() {
  const { db, appDb, threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts);
  const log: string[] = [];
  // The real chats, noting where each rewind and fork cut the saved state.
  const chats: ThreadDeps['threads'] = {
    get: (id) => threads.get(id),
    delete: (id) => threads.delete(id),
    sideChats: (id) => threads.sideChats(id),
    rewind: async (id, cut) => {
      await threads.rewind(id, cut);
      log.push(`rewind ${id} ${cut.upToCheckpointId}`);
    },
    fork: async (from, options) => {
      const forked = await threads.fork(from, options);
      log.push(`fork ${from}>${forked.chat.id} ${options?.upToCheckpointId}`);

      return forked;
    }
  };
  const deps: ThreadDeps = {
    threads: chats,
    transcripts,
    sessions,
    agent: {
      stop: (id) => void log.push(`stop ${id}`),
      forget: (id) => void log.push(`forget ${id}`)
    },
    jobs: { killThread: (id) => void log.push(`jobs ${id}`) },
    networkApprovals: { forget: (id) => void log.push(`network ${id}`) },
    tracker: { forget: async (id) => void log.push(`tracker ${id}`) },
    projects: { forgetThread: (id) => void log.push(`scratch ${id}`), rootOf: async () => '/tmp/work' },
    snapshots: {
      preview: async () => [],
      revert: async () => {
        void log.push('revert');

        return [];
      }
    }
  };
  const id = (await threads.create(null, 'm')).id;
  const saver = saverOn(appDb);
  let latest: string | undefined;
  /** A checkpoint of the chat's saved state, after the last one saved, so that there is one to cut at. */
  const save = async (checkpoint: string) => {
    await saver.put(
      { configurable: { thread_id: id, checkpoint_ns: '', checkpoint_id: latest } },
      { ...emptyCheckpoint(), id: checkpoint },
      { source: 'loop', step: 1, parents: {} }
    );
    latest = checkpoint;
  };

  const turn = async (text: string, checkpoint: string | null) => {
    if (checkpoint) {
      await save(checkpoint);
    }

    await sessions.user(id, text, { attachments: [], checkpointId: checkpoint });
    sessions.emit(id, { type: 'run_end', threadId: id, reason: 'done' });
  };

  return { service: new ThreadService(deps), deps, db, threads, transcripts, sessions, log, id, turn, save };
}

test('deleting a chat removes its side chats first, and everything that belonged to each', async () => {
  const { service, threads, log, id } = await setup();
  const side = { id: await addSideChat(threads, id, { type: 'chat', quote: 'q' }, 'Side chat') };
  await service.delete(id);
  assert.ok(!(await threads.get(id)));
  assert.ok(!(await threads.get(side.id)));
  const steps = (threadId: string) => log.filter((line) => line.endsWith(threadId)).map((line) => line.split(' ')[0]);
  assert.deepEqual(steps(side.id), ['stop', 'jobs', 'forget', 'network', 'tracker', 'scratch']);
  assert.deepEqual(steps(id), ['stop', 'jobs', 'forget', 'network', 'tracker', 'scratch']);
  assert.ok(log.indexOf(`forget ${side.id}`) < log.indexOf(`forget ${id}`), 'side chat goes first');
});

test('rewinding returns the message for editing and cuts the chat there', async () => {
  const { service, sessions, log, id, turn, transcripts } = await setup();
  await turn('one', null);
  await turn('two', 'cp-2');
  const back = await service.rewind(id, 1);
  assert.equal(back.text, 'two');
  assert.deepEqual(
    log.filter((line) => line.startsWith('rewind')),
    [`rewind ${id} cp-2`]
  );
  assert.equal((await transcripts.load(id)).filter((i) => i.kind === 'user').length, 1);
  assert.equal(sessions.snapshot(id).state.blocks.filter((block) => block.kind === 'user').length, 1);
});

test('rewinding to the first message empties the chat', async () => {
  const { service, log, id, turn, transcripts } = await setup();
  await turn('one', null);
  await service.rewind(id, 0);
  assert.deepEqual(
    log.filter((line) => line.startsWith('rewind')),
    [`rewind ${id} null`]
  );
  assert.equal((await transcripts.load(id)).length, 0);
});

test('a message with no saved checkpoint cannot be a starting point, and each action says so in its own words', async () => {
  const { service, id, turn, sessions, db } = await setup();
  await turn('one', null);
  await sessions.user(id, 'two', { attachments: [], checkpointId: null });
  sessions.emit(id, { type: 'run_end', threadId: id, reason: 'done' });
  // a row saved before checkpoints existed has none at all
  db.prepare("UPDATE items SET json = json_remove(json, '$.checkpointId') WHERE kind = 'user' AND json_extract(json, '$.text') = 'two'").run();
  await assert.rejects(service.rewind(id, 1), /to rewind to/);
  await assert.rejects(service.fork(id, 1), /to fork from/);
  await assert.rejects(service.createSideChat(id, 1, { type: 'chat', label: 'l', quote: 'q' }), /to start a side chat from/);
  await assert.rejects(service.rewind(id, 9), /Message not found/);
});

test('forking copies the chat and its saved state up to the chosen message', async () => {
  const { service, log, id, turn, transcripts } = await setup();
  await turn('one', null);
  await turn('two', 'cp-2');
  const forked = await service.fork(id, 1);
  assert.equal((await transcripts.load(forked.id)).filter((i) => i.kind === 'user').length, 1);
  assert.ok(log.includes(`fork ${id}>${forked.id} cp-2`));
});

test('a fork that fails is removed again', async () => {
  const { service, threads, id, turn } = await setup();
  await turn('one', null);
  (service as unknown as { d: ThreadDeps }).d.threads.fork = async () => {
    throw new Error('disk full');
  };

  const before = (await threads.list()).length;
  await assert.rejects(service.fork(id), /disk full/);
  assert.equal((await threads.list()).length, before);
});

test('a side chat is cleaned up, tidied and kept out of the chat list', async () => {
  const { service, threads, id, turn } = await setup();
  await turn('one', null);
  const side = await service.createSideChat(id, undefined, { type: 'doc', label: '  A   long\nlabel ', quote: ' quoted ' });
  assert.match(side.title, /^Side chat · A long label/);
  assert.equal((await threads.sideChats(id))[0].source.quote, 'quoted');
  assert.ok(!(await threads.list()).some((thread) => thread.id === side.id));
  await assert.rejects(service.createSideChat(id, undefined, { type: 'nope' as never, label: 'l', quote: 'q' }), /Invalid side chat source/);
});

test('rewinding with files puts the files back before anything else is cut, and a failed restore cuts nothing', async () => {
  const { service, sessions, log, id, turn, transcripts } = await setup();
  await turn('one', null);
  await turn('two', 'cp-2');
  const { d: deps } = service as unknown as { d: ThreadDeps };
  deps.snapshots.revert = async () => {
    void log.push('revert');

    return [];
  };

  await service.rewind(id, 1, true);
  assert.ok(log.indexOf('revert') < log.findIndex((line) => line.startsWith('rewind ')));
  assert.equal((await transcripts.load(id)).filter((i) => i.kind === 'user').length, 1);

  await turn('three', 'cp-3');
  deps.snapshots.revert = async () => {
    throw new Error('no');
  };

  await assert.rejects(service.rewind(id, 1, true));
  assert.equal((await transcripts.load(id)).filter((i) => i.kind === 'user').length, 2);
  void sessions;
});

test('forking a chat that ends with manual compactions drops them and forks from the pre-compaction checkpoint', async () => {
  const { service, log, id, turn, save, transcripts } = await setup();
  await turn('one', null);
  await save('cp-before-compact');
  await transcripts.appendEvent(id, { type: 'run_start', threadId: id });
  await transcripts.appendEvent(id, { type: 'compacted', summary: 'first summary', checkpointId: 'cp-before-compact' });
  await transcripts.appendEvent(id, { type: 'run_end', threadId: id, reason: 'done' });
  await transcripts.appendEvent(id, { type: 'run_start', threadId: id });
  await transcripts.appendEvent(id, { type: 'compacted', summary: 'second summary', checkpointId: 'cp-after-first' });
  await transcripts.appendEvent(id, { type: 'run_end', threadId: id, reason: 'done' });

  const forked = await service.fork(id);
  const items = await transcripts.load(forked.id);
  assert.equal(items.filter((i) => i.kind === 'user').length, 1);
  assert.equal(items.filter((i) => i.kind === 'event' && i.event.type === 'compacted').length, 0);
  assert.ok(log.includes(`fork ${id}>${forked.id} cp-before-compact`));

  // If a real user turn follows a compaction, forking keeps everything.
  await turn('two', 'cp-2');
  const forkedAfter = await service.fork(id);
  assert.equal((await transcripts.load(forkedAfter.id)).filter((i) => i.kind === 'user').length, 2);
  assert.equal((await transcripts.load(forkedAfter.id)).filter((i) => i.kind === 'event' && i.event.type === 'compacted').length, 2);
  assert.ok(log.includes(`fork ${id}>${forkedAfter.id} undefined`));
});

test('forking also strips pre-existing trailing compactions that lack checkpointId and had a stray thought', async () => {
  const { service, log, id, turn, save, transcripts } = await setup();
  const { d: deps } = service as unknown as { d: ThreadDeps };
  deps.agent.checkpointBeforeCompact = async () => 'cp-resolved-from-saver';
  await turn('one', null);
  await save('cp-resolved-from-saver');
  await transcripts.appendEvent(id, { type: 'run_start', threadId: id });
  await transcripts.appendEvent(id, { type: 'thought', ns: [], text: 'stray' });
  await transcripts.appendEvent(id, { type: 'compacted', summary: 'legacy summary' });
  await transcripts.appendEvent(id, { type: 'run_end', threadId: id, reason: 'done' });

  const forked = await service.fork(id);
  const items = await transcripts.load(forked.id);
  assert.equal(items.filter((i) => i.kind === 'user').length, 1);
  assert.equal(items.filter((i) => i.kind === 'event' && i.event.type === 'compacted').length, 0);
  assert.equal(items.filter((i) => i.kind === 'event' && i.event.type === 'thought').length, 0);
  assert.ok(log.includes(`fork ${id}>${forked.id} cp-resolved-from-saver`));
});

test("deleting a chat also deletes its huddle members' chats, the removed ones too", async () => {
  const { transcripts, deps, threads, id, db } = await setup();
  const huddles = newHuddleStore(db);
  const huddle = huddles.create(id, 'Goal');
  const critic = await threads.create(null, 'm', { title: 'Critic', projectId: null, parentId: id });
  const legal = await threads.create(null, 'm', { title: 'Legal', projectId: null, parentId: id });
  const hat = { id: 'critic', name: 'Critic' } as never;
  huddles.addMember(huddle.id, critic.id, hat);
  huddles.addMember(huddle.id, legal.id, { id: 'legal', name: 'Legal' } as never);
  huddles.setMemberStatus(legal.id, 'removed');
  const membersAtDelete: number[] = [];
  const forget = (threadId: string) => void membersAtDelete.push(huddles.allMembers(threadId).length);
  const chatHats = new ChatHatStore(huddleDbOf(db), new HatStore(huddleDbOf(db)));
  const service = new ThreadService({
    ...deps,
    hooks: [huddleThreadHooks({ huddles, chatHats, transcripts, forget, drop: (id) => huddleDbOf(db).drop(id) })]
  });
  await service.delete(id);
  assert.ok(!(await threads.get(id)));
  assert.ok(!(await threads.get(critic.id)));
  assert.ok(!(await threads.get(legal.id)));
  assert.equal(membersAtDelete[0], 2, 'the huddle is stopped while its members are still there');
});

test('chats left behind by a deleted huddle are found, and forks of a deleted chat are not', async () => {
  const { threads, sessions, id, db } = await setup();
  const parent = await threads.create(null, 'm', { title: 'Parent' });
  const member = await threads.create(null, 'm', { title: 'Critic', projectId: null, parentId: parent.id });
  const huddles = newHuddleStore(db);
  huddles.addMember(huddles.create(parent.id, 'price it').id, member.id, { id: 'critic', name: 'Critic' } as never);
  const fork = await threads.create(null, 'm', { title: 'A fork', projectId: null, parentId: parent.id });
  await sessions.user(fork.id, 'Try another angle', { attachments: [], checkpointId: null });
  assert.deepEqual(await threads.orphanedAgentChats(), [], 'a member whose chat is still here is not orphaned');
  await threads.delete(parent.id);
  void id;
  assert.deepEqual(await threads.orphanedAgentChats(), [member.id]);
});

test('forking copies the huddles in the copied transcript with their members, floor and hatched experts', async () => {
  const { deps, threads, sessions, log, id, turn, transcripts, db } = await setup();
  const huddles = newHuddleStore(db);
  const chatHats = new ChatHatStore(huddleDbOf(db), new HatStore(huddleDbOf(db)));
  const hatched = chatHats.create(id, { name: 'Tax Guru', initials: 'TG', color: 3, short: '', prompt: 'p' }, 5);
  const huddle = huddles.create(id, 'Goal');
  const member = await threads.create(null, 'm', { title: 'Tax Guru', projectId: null, parentId: id });
  await sessions.user(member.id, 'brief', { attachments: [], checkpointId: null });
  huddles.addMember(huddle.id, member.id, hatched);
  const msg = huddles.post({
    huddleId: huddle.id,
    from: `agent:${member.id}`,
    to: null,
    rootId: null,
    artifactId: null,
    quote: '',
    body: 'my take',
    depth: 0
  });
  huddles.queue(member.id, msg.id);
  sessions.emit(id, toFeatureEvent({ type: 'huddle_marker', at: 'start', huddleId: huddle.id, goal: 'Goal', ts: 1 }));
  await turn('one', 'cp-1');
  const service = new ThreadService({
    ...deps,
    hooks: [huddleThreadHooks({ huddles, chatHats, transcripts, forget: () => undefined, drop: (id) => huddleDbOf(db).drop(id) })]
  });
  const forked = await service.fork(id);

  const copy = huddles.ofThread(forked.id);
  assert.equal(copy.length, 1);
  assert.equal(copy[0].status, 'paused');
  const [copiedMember] = huddles.everyMember(copy[0].id);
  assert.notEqual(copiedMember.threadId, member.id);
  assert.equal((await transcripts.load(copiedMember.threadId)).filter((i) => i.kind === 'user').length, 1);
  assert.ok(log.includes(`fork ${member.id}>${copiedMember.threadId} undefined`));
  assert.equal((await threads.get(copiedMember.threadId))?.parentId, forked.id);
  const [floor] = huddles.floor(copy[0].id);
  assert.equal(floor.from, `agent:${copiedMember.threadId}`);
  assert.equal(huddles.takeInbox(copiedMember.threadId).length, 1);
  const [hat] = chatHats.list(forked.id);
  assert.equal(hat.name, 'Tax Guru');
  assert.notEqual(hat.id, hatched.id);
  assert.equal(copiedMember.hatId, hat.id);
  assert.ok(transcripts.transcriptHas(forked.id, copy[0].id));
  assert.ok(!(await transcripts.transcriptHas(forked.id, huddle.id)));
  assert.equal(huddles.ofThread(id).length, 1);
});

test('rewinding puts back who the user was talking to as of the message before', async () => {
  const { service, id, deps, transcripts, save } = await setup();
  const set: Array<string | null> = [];
  const huddles = { setFocus: (_threadId: string, hatId: string | null) => void set.push(hatId) } as HuddleStore;
  const hooks = huddleThreadHooks({ huddles, chatHats: { copyThread: () => new Map() }, transcripts, forget: () => undefined, drop: () => undefined });
  const svc = new ThreadService({ ...deps, hooks: [hooks] });
  await transcripts.appendUser(id, 'to Ada', { attachments: [], checkpointId: 'cp1', quiet: true, replyTo: 'Ada', focusHatId: 'hat-ada' });
  await transcripts.appendUser(id, 'to anyone', { attachments: [], checkpointId: 'cp2' });
  await transcripts.appendUser(id, 'later', { attachments: [], checkpointId: 'cp3' });
  await save('cp2');
  await save('cp3');
  await svc.rewind(id, 2);
  await svc.rewind(id, 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(set, [null, 'hat-ada']);
  void service;
});

test('a fork that a feature cannot follow leaves nothing behind, the chats copied for it included', async () => {
  const { deps, threads, id, turn } = await setup();
  await turn('one', null);
  const owned = await threads.create(null, 'm', { title: 'Critic', projectId: null, parentId: id });
  const copies: string[] = [];
  const service = new ThreadService({
    ...deps,
    hooks: [
      {
        onFork: async ({ copyChat }) => {
          copies.push(await copyChat(owned.id, 'Critic'));
          throw new Error('disk full');
        }
      }
    ]
  });
  await assert.rejects(service.fork(id), /disk full/);
  assert.equal(copies.length, 1);
  assert.ok(!(await threads.get(copies[0])));
  assert.ok(await threads.get(owned.id));
});

test('a feature that fails does not keep a chat from being deleted, and the next one is still told', async () => {
  const { deps, threads, id } = await setup();
  const told: string[] = [];
  const reported: unknown[] = [];
  const { error } = console;
  console.error = (...parts: unknown[]) => void reported.push(parts[0]);
  try {
    const failing = () => {
      throw new Error('no such worktree');
    };

    const service = new ThreadService({
      ...deps,
      hooks: [{ onDelete: failing }, { onDelete: () => void told.push('before'), onDeleted: () => void told.push('after') }]
    });
    await service.delete(id);
  } finally {
    console.error = error;
  }

  assert.ok(!(await threads.get(id)));
  assert.deepEqual(told, ['before', 'after']);
  assert.deepEqual(reported, ['[threads] onDelete failed']);
});
