import type { FeatureDb } from '@mempengy/core/storage';
// The huddle, the workers and the meeting tool are set up once per user, many times in one process, over one shared database each.
import { createDatabaseData } from '@mempengy/core/data/database';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openOwnedFeatureDatabase } from '@mempengy/core/contrib-host/feature-ownership';
import type { FeatureContext, FeatureRuntime, MainFeature } from '@mempengy/core/contrib-host/types';
import { EventBus } from '@mempengy/core/event-bus';
import type { FirstPartyStartDeps } from '@mempengy/core/first-party';
import { currentOwnerId, runAsOwner } from '@mempengy/core/ownership';
import { huddleMain } from '@mempengy/features/huddle/main';
import { createHuddleData, type HuddleDatabase } from '@mempengy/features/huddle/data/database';
import { migrations as huddleMigrations } from '@mempengy/features/huddle/data/migrations';
import { HuddleRecords } from '@mempengy/features/huddle/server/records';
import { ID_BLOCK_SIZE, ID_FLOOR } from '@mempengy/features/huddle/data/row-ids';
import { HuddleStore } from '@mempengy/features/huddle/server/store';
import { meetingMain } from '@mempengy/features/meeting/main';
import { workerMain } from '@mempengy/features/worker/main';
import { migrations as workerMigrations } from '@mempengy/features/worker/data/migrations';
import { createWorkerData, type WorkerDatabase } from '@mempengy/features/worker/data/database';
import { WorkerStore } from '@mempengy/features/worker/server/store';
import { openFeatureDatabases, dataSideOf } from '../support/db-fixture';
import { openStores } from '../support/stores';

const ALICE = 'hub:alice';
const BOB = 'hub:bob';

type Runtime = FeatureRuntime & { isBusy: () => boolean };

interface Api {
  [method: string]: (...args: unknown[]) => unknown;
}

/** One process: the app's database and each feature's, opened once, and a way to set a feature up for a user. */
async function startProcess() {
  const directory = mkdtempSync(join(tmpdir(), 'pengy-tenancy-huddle-'));
  const stores = openStores(join(directory, 'app.db'));
  const open = openFeatureDatabases(join(directory, 'features'));
  const huddleDatabase = await openOwnedFeatureDatabase<HuddleDatabase>(open, 'huddle', huddleMigrations);
  const workerDatabase = await openOwnedFeatureDatabase<WorkerDatabase>(open, 'worker', workerMigrations);
  const runsElsewhere = new Set<string>();

  async function setUp(ownerId: string, feature: MainFeature, database: unknown) {
    const busy = new Set<string>();
    const bus = new EventBus();
    const context = {
      settings: { read: <Value>(defaults: Value) => defaults, write: () => undefined },
      dataClient: () => feature.dataHalf!.implement(dataSideOf(database as FeatureDb) as never),
      rootOf: () => null,
      isRunningElsewhere: async (threadId: string) => runsElsewhere.has(threadId),
      core: {
        appData: createDatabaseData(stores.appDb),
        threads: stores.threads,
        transcripts: stores.transcripts,
        settings: {
          profile: { personaName: 'Pengy', userName: '' },
          permissionMode: 'ask',
          maxParallelAgents: 2,
          activeModel: 'model',
          orchestrator: { isOn: false }
        },
        workspacesDir: join(directory, 'workspaces'),
        notifyWhenAway: () => undefined
      }
    } as unknown as FeatureContext;
    const dependencies = {
      artifacts: { list: async () => [] },
      comments: { add: async () => ({ id: 1 }), reply: () => ({}), resolve: async () => undefined, list: async () => [] },
      runs: {
        start: (threadId: string) => void busy.add(threadId),
        stop: (threadId: string) => void busy.delete(threadId),
        isBusy: (threadId: string) => busy.has(threadId),
        workFinished: () => undefined
      },
      sessions: { user: () => undefined, emit: () => undefined, snapshot: () => ({ state: { status: 'idle' } }) },
      usage: { spentBy: async () => 0 }
    } as unknown as FirstPartyStartDeps;

    return runAsOwner(ownerId, async () => {
      const runtime = (await feature.setup!(context)) as Runtime;
      runtime.listen?.(bus);
      const api = (runtime.start?.(dependencies)?.handlers ?? {}) as Api;
      /** Calls a channel as this user, and waits for what it writes, as the host does. */
      const call = <Result>(method: string, ...args: unknown[]) =>
        runAsOwner(ownerId, async () => {
          const result = await api[method](...args);
          await runtime.flush?.();

          return result as Result;
        });

      const statusOf = async (threadId: string) => {
        const huddle = await call<{ status: string }>('get', threadId);

        return huddle.status;
      };

      return { runtime, bus, busy, call, statusOf };
    });
  }

  const newChat = (ownerId: string) => runAsOwner(ownerId, () => stores.threads.create(null, 'model', { title: `Chat of ${currentOwnerId()}` }));

  return {
    directory,
    huddleDatabase,
    workerDatabase,
    runsElsewhere,
    newChat,
    huddle: (ownerId: string) => setUp(ownerId, huddleMain, huddleDatabase),
    worker: (ownerId: string) => setUp(ownerId, workerMain, workerDatabase),
    meeting: (ownerId: string) => setUp(ownerId, meetingMain, undefined)
  };
}

const expert = { name: 'Brand Voice', short: 'Words', prompt: 'You are the voice.', color: 3 };

interface Named {
  id: string;
  name: string;
}

const customOf = (hats: (Named & { hatched?: boolean })[]) => hats.filter((hat) => hat.id.startsWith('custom-')).map((hat) => hat.name);

test('experts, teams and huddles stay with their user, and are there again after closing', async () => {
  const process = await startProcess();
  const alice = await process.huddle(ALICE);
  const bob = await process.huddle(BOB);
  const aliceChat = await process.newChat(ALICE);
  const bobChat = await process.newChat(BOB);

  await alice.call('saveHat', expert);
  await alice.call('saveTeam', { name: 'Alice team', hatIds: ['critic'] });
  assert.deepEqual(customOf(await bob.call('listHats')), []);
  assert.deepEqual(await bob.call('listTeams'), []);
  await bob.call('saveHat', expert);

  await alice.call('start', aliceChat.id, 'Price', ['critic', 'legal']);
  await bob.call('start', bobChat.id, 'Name', ['critic', 'legal']);
  assert.equal(await bob.call('get', aliceChat.id), null);

  await alice.call('forceStop', aliceChat.id);
  await alice.runtime.onQuit!();
  const bobs = await bob.call<{ goal: string }>('get', bobChat.id);
  assert.equal(bobs.goal, 'Name', "closing one user's leaves the other's running");
  await bob.call('saveTeam', { name: 'Bob team', hatIds: ['legal'] });

  const aliceAgain = await process.huddle(ALICE);
  assert.deepEqual(customOf(await aliceAgain.call('listHats')), ['Brand Voice']);
  const teams = await aliceAgain.call<Named[]>('listTeams');
  assert.deepEqual(
    teams.map((team) => team.name),
    ['Alice team']
  );
  assert.deepEqual(Object.values(await aliceAgain.call<Record<string, string>>('names', aliceChat.id)).sort(), ['Critic', 'Legal']);
});

test('two users and two processes writing messages never take the same number', async () => {
  const process = await startProcess();
  const openAs = (ownerId: string) => runAsOwner(ownerId, () => HuddleRecords.open(createHuddleData(dataSideOf(process.huddleDatabase))));
  // Bob has rows from before numbers came in blocks.
  await runAsOwner(BOB, async () => {
    const { kysely } = process.huddleDatabase;
    await kysely
      .insertInto('huddles')
      .values({ id: 'old', thread_id: 'old-chat', status: 'ended', goal: '', budget_tokens: 0, started_at: 1, ended_at: 2, summary: '' })
      .execute();
    await kysely
      .insertInto('huddle_messages')
      .values({
        id: 1,
        huddle_id: 'old',
        from: 'user',
        to: null,
        root_id: null,
        artifact_id: null,
        comment_id: null,
        quote: '',
        body: 'old',
        depth: 0,
        created_at: 1
      })
      .execute();
    await kysely.insertInto('huddle_inbox').values({ id: 1, recipient: 'old-member', message_id: 1, delivered: 1 }).execute();
  });
  // Alice twice over, as on two servers.
  const all = [await openAs(ALICE), await openAs(ALICE), await openAs(BOB)];
  const stores = all.map((records) => new HuddleStore(records));
  const huddleIds = stores.map((store, index) => runAsOwner(index === 2 ? BOB : ALICE, () => store.create(`chat-${index}`, 'goal').id));
  const ids: number[] = [];
  // More than one block each, so that blocks are also fetched while writing.
  for (let i = 0; i < ID_BLOCK_SIZE * 2; i++) {
    for (const [index, store] of stores.entries()) {
      runAsOwner(index === 2 ? BOB : ALICE, () => {
        const message = store.post({
          huddleId: huddleIds[index],
          from: 'user',
          to: null,
          rootId: null,
          artifactId: null,
          quote: '',
          body: 'hello',
          depth: 0
        });
        store.queue('someone', message.id);
        ids.push(message.id);
      });
    }

    if (i % 32 === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  for (const records of all) {
    await records.flush();
  }

  assert.equal(new Set(ids).size, ids.length);
  assert.ok(Math.min(...ids) >= ID_FLOOR);
  const rowsOf = (ownerId: string) => runAsOwner(ownerId, () => process.huddleDatabase.kysely.selectFrom('huddle_messages').select('id').execute());
  const aliceRows = await rowsOf(ALICE);
  assert.equal(aliceRows.length, ID_BLOCK_SIZE * 4);
  const bobRows = await rowsOf(BOB);
  assert.equal(bobRows.length, ID_BLOCK_SIZE * 2 + 1);
});

test('a huddle is busy while it works, not while paused, and after closing it starts nothing', async () => {
  const process = await startProcess();
  const alice = await process.huddle(ALICE);
  const chat = await process.newChat(ALICE);
  assert.equal(alice.runtime.isBusy(), false);
  await alice.call('start', chat.id, 'Price', ['critic', 'legal']);
  assert.equal(alice.runtime.isBusy(), true, 'running');
  await alice.call('stop', chat.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alice.runtime.isBusy(), false, 'paused');
  await alice.call('resume', chat.id);
  await alice.call('end', chat.id);
  assert.equal(alice.runtime.isBusy(), true, 'winding up, with its timer');
  await alice.runtime.onQuit!();
  assert.equal(alice.runtime.isBusy(), false);
  const started = alice.busy.size;
  runAsOwner(ALICE, () => alice.runtime.fullHooks!.onTurnEnd?.(chat.id, 'done'));
  assert.equal(alice.busy.size, started);
});

test('an expert that is answering keeps the huddle busy', async () => {
  const process = await startProcess();
  const alice = await process.huddle(ALICE);
  const chat = await process.newChat(ALICE);
  const asking = runAsOwner(ALICE, () => alice.runtime.fullHooks!.takeMessage!(chat.id, { text: '@Critic is this right?', hasAttachments: false }));
  assert.equal(asking, true);
  assert.equal(alice.runtime.isBusy(), true, 'while the expert is being seated');
  for (let i = 0; i < 50 && !alice.busy.size; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.equal(alice.runtime.isBusy(), true, 'while it answers');
  const [member] = [...alice.busy];
  runAsOwner(ALICE, () => alice.runtime.fullHooks!.onTurnEnd!(member, 'done'));
  for (let i = 0; i < 50 && alice.runtime.isBusy(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.equal(alice.runtime.isBusy(), false);
});

test('opening leaves alone a huddle another server runs, and pauses one that nothing runs', async () => {
  const process = await startProcess();
  const first = await process.huddle(ALICE);
  const elsewhere = await process.newChat(ALICE);
  const abandoned = await process.newChat(ALICE);
  await first.call('start', elsewhere.id, 'Held', ['critic', 'legal']);
  await first.call('start', abandoned.id, 'Left', ['critic', 'legal']);
  process.runsElsewhere.add([...first.busy][0]);

  const second = await process.huddle(ALICE);
  await second.runtime.flush!();
  assert.equal(await second.statusOf(elsewhere.id), 'running');
  assert.equal(await second.statusOf(abandoned.id), 'paused');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(second.runtime.isBusy(), false, 'what the other server runs is not waited for here');
});

test('workers stay with their user, survive closing, and only those nothing runs are interrupted', async () => {
  const process = await startProcess();
  const openStore = (ownerId: string) =>
    runAsOwner(ownerId, async () => {
      const store = new WorkerStore(createWorkerData(dataSideOf(process.workerDatabase)), process.directory, async (threadId) =>
        process.runsElsewhere.has(threadId)
      );
      await store.whenReady();

      return store;
    });
  const register = (store: WorkerStore, ownerId: string, threadId: string) =>
    runAsOwner(ownerId, () =>
      store.register({ threadId, parentThreadId: `parent-${ownerId}`, name: 'docs', branch: 'b', path: '/nowhere', baseCommit: 'abc' })
    );
  const alice = await openStore(ALICE);
  const bob = await openStore(BOB);
  await register(alice, ALICE, 'alice-held');
  await register(alice, ALICE, 'alice-abandoned');
  await register(bob, BOB, 'bob-worker');
  assert.deepEqual(alice.allThreadIds().sort(), ['alice-abandoned', 'alice-held']);
  assert.equal(alice.isBusy(), true);

  process.runsElsewhere.add('alice-held');
  const aliceElsewhere = await openStore(ALICE);
  assert.equal(aliceElsewhere.get('alice-held')!.status, 'running');
  assert.equal(aliceElsewhere.get('alice-abandoned')!.status, 'interrupted');
  assert.equal(aliceElsewhere.get('bob-worker'), undefined);
  assert.equal(aliceElsewhere.isBusy(), false);
  await alice.close();
  const bobAgain = await openStore(BOB);
  assert.equal(bobAgain.get('bob-worker')!.status, 'interrupted', "Bob's was not touched by Alice's openings");
});

test('the worker feature is busy while a worker runs and writes nothing once closed', async () => {
  const process = await startProcess();
  const alice = await process.worker(ALICE);
  const bob = await process.worker(BOB);
  assert.equal(alice.runtime.isBusy(), false);
  await alice.runtime.onQuit!();
  runAsOwner(ALICE, () => alice.bus.emit('turnEnded', { threadId: 'any', text: '', outcome: 'done' }));
  assert.equal(alice.runtime.isBusy(), false);
  assert.equal(bob.runtime.isBusy(), false);
});

test('the meeting tool can be set up for each user', async () => {
  const process = await startProcess();
  const alice = await process.meeting(ALICE);
  const bob = await process.meeting(BOB);
  assert.equal(alice.runtime.tools!().length, 1);
  assert.equal(bob.runtime.tools!().length, 1);
});
