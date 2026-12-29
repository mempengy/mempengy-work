import { rawDataHalf } from '../support/raw-data-half';
/** Two users' hosts over one set of feature database connections, as a Hub makes them. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFeatureDatabases, createFeatureHost, registerFeatureStatics, type HostDeps } from '@mempengy/core/contrib-host/host';
import type { FeatureContext, MainFeature } from '@mempengy/core/contrib-host/types';
import { clearFileEngines, fileFormats } from '@mempengy/core/file-engine';
import { currentAudience, currentOwnerId, runAsOwner } from '@mempengy/core/ownership';
import { col, type FeatureDb, type NamedMigrations, type OpenFeatureDatabase } from '@mempengy/core/storage';
import { memoryMain } from '@mempengy/features/memory/main';
import { channelOf } from '@mempengy/shared/contrib';
import type { Generated } from 'kysely';
import { openFeatureDatabases } from '../support/db-fixture';

const migrations: NamedMigrations = {
  '0001_initial': {
    up: (builder) => builder.createTable('entry', { columns: { id: col.autoId(), body: col.text({ notNull: true }) } })
  }
};

interface Entries {
  entry: { id: Generated<number>; body: string; owner_id: Generated<string> };
}

const handlersOf = (host: Awaited<ReturnType<typeof createFeatureHost>>) => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  host.registerIpc((channel, listener) => void handlers.set(channel, listener));

  return (feature: string, method: string, ...args: unknown[]) => Promise.resolve(handlers.get(channelOf(feature, method))!(null, ...args));
};

/** A process: folders, one set of database connections, and a host for whichever user is asked for. */
function startProcess() {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-feature-hosts-'));
  const opened: string[] = [];
  const open = openFeatureDatabases(join(dir, 'databases'));
  const databases = createFeatureDatabases(((id, steps) => {
    opened.push(id);

    return open(id, steps);
  }) as OpenFeatureDatabase);
  const heard: (string | undefined)[] = [];
  const startHost = (ownerId: string, features: readonly MainFeature[]) => {
    const deps: HostDeps = {
      ownerId,
      databases,
      settingsDir: join(dir, 'config'),
      dataDir: join(dir, 'data'),
      cacheDir: join(dir, 'cache'),
      chat: () => undefined,
      resourceIdOf: (id) => id,
      rootOf: () => null,
      spawnIsolated: () => {
        throw new Error('not used');
      },
      astGrep: async () => null,
      invalidateAgents: () => undefined,
      windowOfSender: () => undefined,
      send: () => heard.push(currentAudience()?.ownerId)
    };

    return createFeatureHost(features, deps);
  };

  return { dir, databases, opened, heard, startHost };
}

/** A feature that keeps what it is told in a field, and in each of the places the host gives it. */
function createProbe() {
  const probe = { isFailing: false, contexts: [] as FeatureContext[], views: [] as FeatureDb<Entries>[], quits: [] as string[] };
  const kept = rawDataHalf<Entries>(migrations);
  const feature: MainFeature = {
    manifest: { id: 'probe' },
    dataHalf: kept.dataHalf,
    async setup(context) {
      const database = await kept.openDatabase(context);
      if (probe.isFailing) {
        throw new Error('simulated failure');
      }

      probe.contexts.push(context);
      probe.views.push(database);
      const remembered: string[] = [];
      let isWorking = false;

      return {
        isBusy: () => isWorking,
        onQuit: () => void probe.quits.push(`quit ${currentOwnerId()}`),
        flush: async () => void probe.quits.push(`flush ${currentOwnerId()}`),
        ipc: {
          id: 'probe',
          handlers: {
            keep: async (value: unknown) => {
              const text = String(value);
              isWorking = true;
              remembered.push(text);
              context.settings.write({ last: text });
              context.secrets.set('key', text);
              writeFileSync(join(context.dataDir(), 'data.txt'), text);
              writeFileSync(join(context.cacheDir(), 'cache.txt'), text);
              await database.run(database.kysely.insertInto('entry').values({ body: text }));
              isWorking = false;
            },
            read: async () => ({
              remembered,
              settings: context.settings.read({ last: '' }).last,
              secret: context.secrets.get('key'),
              dataFile: readIfThere(join(context.dataDir(), 'data.txt')),
              cacheFile: readIfThere(join(context.cacheDir(), 'cache.txt')),
              rows: await bodiesIn(database)
            })
          }
        }
      };
    }
  };

  return { probe, feature };
}

const bodiesIn = async (database: FeatureDb<Entries>) => {
  const rows = await database.all(database.kysely.selectFrom('entry').select('body').orderBy('id'));

  return rows.map((row) => row.body);
};

const readIfThere = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined);

const everything = (value: string) => ({ remembered: [value], settings: value, secret: value, dataFile: value, cacheFile: value, rows: [value] });

test('nothing of one user’s reaches another’s host, while both work at once', async () => {
  const { startHost, opened } = startProcess();
  const { feature } = createProbe();
  const [alice, bob] = await Promise.all([startHost('hub:alice', [feature]), startHost('hub:bob', [feature])]);
  const askAlice = handlersOf(alice);
  const askBob = handlersOf(bob);
  await Promise.all([askAlice('probe', 'keep', 'alice'), askBob('probe', 'keep', 'bob')]);

  assert.deepEqual(await askAlice('probe', 'read'), everything('alice'));
  assert.deepEqual(await askBob('probe', 'read'), everything('bob'));
  assert.deepEqual(opened, ['probe'], 'both asked at once, and the database was opened and migrated once');
});

test('one host closes and the other goes on, and a reopened one finds its own', async () => {
  const { startHost, opened, databases } = startProcess();
  const { probe, feature } = createProbe();
  const alice = await startHost('hub:alice', [feature]);
  const bob = await startHost('hub:bob', [feature]);
  await handlersOf(alice)('probe', 'keep', 'alice');
  await handlersOf(bob)('probe', 'keep', 'bob');
  probe.quits.length = 0;
  await Promise.all([alice.dispose(), alice.dispose()]);
  await alice.dispose();
  assert.deepEqual(probe.quits, ['quit hub:alice', 'flush hub:alice'], 'each once, as the owner, however often it is disposed');

  assert.deepEqual(await handlersOf(bob)('probe', 'read'), everything('bob'));
  await probe.views[0].close();
  assert.deepEqual(await handlersOf(bob)('probe', 'read'), everything('bob'), 'closing a view leaves the connection open');

  const again = await startHost('hub:alice', [feature]);
  const read = (await handlersOf(again)('probe', 'read')) as ReturnType<typeof everything>;
  assert.deepEqual(read.rows, ['alice']);
  assert.equal(read.settings, 'alice');
  assert.deepEqual(read.remembered, [], 'what was only in memory went with the host');
  assert.deepEqual(opened, ['probe']);

  await databases.close();
  await assert.rejects(() => databases.viewFor('hub:alice', 'probe', migrations), /closed/);
});

test('a database view refuses a query made while acting for another user', async () => {
  const { startHost } = startProcess();
  const { probe, feature } = createProbe();
  await startHost('hub:alice', [feature]);
  const [database] = probe.views;
  const rows = () => database.kysely.selectFrom('entry').select(['body', 'owner_id']);
  await database.run(database.kysely.insertInto('entry').values({ body: 'mine' }));

  await assert.rejects(() => runAsOwner('hub:bob', () => database.all(rows())), /another/);
  await assert.rejects(() => runAsOwner('hub:bob', () => rows().execute()), /another/);
  await assert.rejects(() => runAsOwner('hub:bob', () => database.run(database.kysely.deleteFrom('entry'))), /another/);
  await assert.rejects(() => runAsOwner('hub:bob', () => database.transaction(async (tx) => void (await tx.deleteFrom('entry').execute()))), /another/);
  assert.deepEqual(await rows().execute(), [{ body: 'mine', owner_id: 'hub:alice' }], 'with nobody acting it is the owner’s');
});

test('a setup that fails for one user leaves the other’s feature and the shared database as they were', async () => {
  const { startHost } = startProcess();
  const { probe, feature } = createProbe();
  const alice = await startHost('hub:alice', [feature]);
  await handlersOf(alice)('probe', 'keep', 'alice');
  probe.isFailing = true;
  const bob = await startHost('hub:bob', [feature]);
  assert.equal(bob.isBusy(), false);
  await bob.dispose();

  assert.deepEqual(await handlersOf(alice)('probe', 'read'), everything('alice'));
});

test('a database that fails to open is tried again by the next one asking', async () => {
  const open = openFeatureDatabases(mkdtempSync(join(tmpdir(), 'pengy-feature-hosts-')));
  let attempts = 0;
  const databases = createFeatureDatabases(((id, steps) => {
    attempts += 1;

    return attempts === 1 ? Promise.reject(new Error('simulated failure')) : open(id, steps);
  }) as OpenFeatureDatabase);

  await assert.rejects(() => databases.viewFor('hub:alice', 'probe', migrations), /simulated failure/);
  const database = await databases.viewFor<Entries>('hub:bob', 'probe', migrations);
  assert.deepEqual(await database.all(database.kysely.selectFrom('entry').select('body')), []);
  await databases.close();
});

test('a host is busy while a feature has work under way, and pushes from a timer to its owner only', async () => {
  const { startHost, heard } = startProcess();
  const { probe, feature } = createProbe();
  const alice = await startHost('hub:alice', [feature]);
  assert.equal(alice.isBusy(), false);
  const working = handlersOf(alice)('probe', 'keep', 'alice');
  assert.equal(alice.isBusy(), true);
  await working;
  assert.equal(alice.isBusy(), false);

  probe.contexts[0].push({ id: 'probe' } as never, 'changed' as never, undefined as never);
  assert.deepEqual(heard, ['hub:alice']);
});

test('what a feature gives that is code is registered without setting it up, and again changes nothing', () => {
  clearFileEngines();
  const feature: MainFeature = {
    manifest: { id: 'probe' },
    fileEngines: { xlsx: { untitled: 'Spreadsheet' } as never },
    setup: () => {
      throw new Error('not called');
    }
  };
  registerFeatureStatics([feature]);
  registerFeatureStatics([feature]);

  assert.deepEqual(fileFormats(), ['xlsx']);
});

test('the memory feature keeps each user’s notes out of the other’s prompt and file, and after a restart', async () => {
  const { dir, startHost } = startProcess();
  const alice = await startHost('hub:alice', [memoryMain]);
  const bob = await startHost('hub:bob', [memoryMain]);
  const promptOf = (host: typeof alice) => host.privileged.agentExtension!.aboutUser!() ?? '';
  const save = alice.tools().find((candidate) => candidate.name === 'memory_save')!;
  await save.invoke({ note: 'Alice is allergic to peanuts' });
  await handlersOf(bob)('memory', 'list');

  assert.match(promptOf(alice), /peanuts/);
  assert.doesNotMatch(promptOf(bob), /peanuts/);
  assert.deepEqual(await handlersOf(bob)('memory', 'list'), []);

  const bobSave = bob.tools().find((candidate) => candidate.name === 'memory_save')!;
  await bobSave.invoke({ note: 'Bob prefers tabs' });
  const settingsFiles = readdirSync(join(dir, 'config'), { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('memory.json'))
    .map((path) => readFileSync(join(dir, 'config', path), 'utf8'));
  const [bobsFile] = settingsFiles.filter((text) => text.includes('tabs'));
  assert.equal(settingsFiles.length, 2);
  assert.doesNotMatch(bobsFile, /peanuts/);

  await alice.dispose();
  await bob.dispose();
  const aliceAgain = await startHost('hub:alice', [memoryMain]);
  assert.match(promptOf(aliceAgain), /peanuts/);
  assert.doesNotMatch(promptOf(aliceAgain), /tabs/);
});
