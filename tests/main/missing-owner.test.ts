import { DatabaseTranscripts } from '@mempengy/core/data/database/transcripts';
import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeRpcValue } from '@mempengy/shared/transport';
import { bootCore } from '@mempengy/server/boot-core';
import { getUser, runAsUser } from '@mempengy/server/identity';
import { startHttpServer } from '@mempengy/server/http-server';
import { Cluster } from '@mempengy/core/cluster';
import { ThreadStore } from '@mempengy/core/db';
import { openAppDatabase, APP_OWNERSHIP } from '@mempengy/core/domains';
import { currentOwnerId, OwnerScopePlugin, runAsOwner, runUnscoped, scopeSettings, setMissingOwnerPolicy } from '@mempengy/core/ownership';
import { createNodePlatform } from '@mempengy/core/platform';
import { SessionStore } from '@mempengy/core/sessions';
import { isDatabaseReady, storageRegistry, type Notifications } from '@mempengy/core/storage';
import { TranscriptStore } from '@mempengy/core/transcript-store';
import { RuntimeRegistry } from '@mempengy/core/workspace/remote';
import { API_VERSION } from '@mempengy/core/workspace/remote/frames';
import type { Link } from '@mempengy/core/workspace/remote/link';

const NO_USER = /No user is behind this work/;

const openDatabase = async () => openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));

const threadRow = (id: string, title: string) => ({ id, title, model: 'm', created_at: 1, updated_at: 1 });

afterEach(() => {
  setMissingOwnerPolicy('single-user');
  mock.restoreAll();
});

describe('work with no user', () => {
  it('is the local user by default', () => {
    assert.equal(currentOwnerId(), 'local');
    assert.equal(runUnscoped(currentOwnerId), 'local');
    assert.deepEqual(scopeSettings(), { ownerId: 'local', isUnscoped: false });
  });

  it('is warned about once for each place when the policy is to log', () => {
    const warnings = mock.method(console, 'warn', () => undefined);
    setMissingOwnerPolicy('log');
    const askTwice = () => [1, 2].map(() => currentOwnerId());
    assert.deepEqual(askTwice(), ['local', 'local']);
    assert.equal(warnings.mock.callCount(), 1);
    assert.equal(currentOwnerId(), 'local');
    assert.equal(warnings.mock.callCount(), 2);
    assert.match(String(warnings.mock.calls[0].arguments[0]), /missing-owner\.test\.ts:\d+/);
  });

  it('is refused by the owner, the query rule and the row security settings', async () => {
    const db = await openDatabase();
    setMissingOwnerPolicy('refuse');
    assert.throws(() => currentOwnerId(), NO_USER);
    assert.throws(() => scopeSettings(), NO_USER);
    await assert.rejects(async () => db.selectFrom('threads').select('id').execute(), NO_USER);
    // Work that asks for everyone has no single owner either, but its queries run.
    assert.throws(() => runUnscoped(currentOwnerId), NO_USER);
    assert.deepEqual(
      runUnscoped(() => scopeSettings()),
      { ownerId: '', isUnscoped: true }
    );
    assert.deepEqual(await runUnscoped(async () => db.selectFrom('threads').select('id').execute()), []);
    assert.equal(await isDatabaseReady(db), true);
    assert.equal(runAsOwner('alice', currentOwnerId), 'alice');
    await db.destroy();
  });
});

describe('a database bound to one owner', () => {
  it('serves its owner and nobody else, whatever is asked of it', async () => {
    const db = await openDatabase();
    const alices = db.withoutPlugins().withPlugin(new OwnerScopePlugin(APP_OWNERSHIP.map, { boundTo: 'alice' }));
    const bobs = db.withoutPlugins().withPlugin(new OwnerScopePlugin(APP_OWNERSHIP.map, { boundTo: 'bob' }));
    setMissingOwnerPolicy('refuse');

    // With nobody acting, it is the bound owner's.
    await alices.insertInto('threads').values(threadRow('t-alice', 'Alice chat')).execute();
    await runAsOwner('bob', async () => bobs.insertInto('threads').values(threadRow('t-bob', 'Bob chat')).execute());
    assert.deepEqual(await alices.selectFrom('threads').select('title').execute(), [{ title: 'Alice chat' }]);
    assert.deepEqual(await runAsOwner('alice', async () => alices.selectFrom('threads').select('title').execute()), [{ title: 'Alice chat' }]);
    await alices.updateTable('threads').set({ title: 'Renamed' }).execute();
    await alices.deleteFrom('threads').where('id', '=', 't-bob').execute();
    assert.deepEqual(await bobs.selectFrom('threads').select('title').execute(), [{ title: 'Bob chat' }]);

    const queries: (() => Promise<unknown>)[] = [
      () => alices.selectFrom('threads').selectAll().execute(),
      () => alices.insertInto('threads').values(threadRow('t-other', 'Planted')).execute(),
      () => alices.updateTable('threads').set({ title: 'Taken' }).execute(),
      () => alices.deleteFrom('threads').execute()
    ];
    for (const query of queries) {
      await assert.rejects(async () => runAsOwner('bob', query), /belongs to another user/);
    }

    // Work that sees every user's rows elsewhere still sees only the bound owner's here.
    const seenUnscoped = await runUnscoped(async () => alices.selectFrom('threads').select(['owner_id', 'title']).execute());
    assert.deepEqual(seenUnscoped, [{ owner_id: 'alice', title: 'Renamed' }]);
    await db.destroy();
  });
});

describe('a chat brought up by work that has no user', () => {
  it('belongs to its owner, and what it was saying is saved', async () => {
    const db = await openDatabase();
    const threads = new ThreadStore(db);
    const transcripts = new TranscriptStore(new DatabaseTranscripts(db), threads);
    const sessions = new SessionStore(threads, transcripts);
    const chat = await runAsOwner('alice', () => threads.create(null, 'm'));
    const heard: string[] = [];
    runAsOwner('alice', () => sessions.attach({ send: () => void heard.push('alice'), alive: () => true }));
    runAsOwner('bob', () => sessions.attach({ send: () => void heard.push('bob'), alive: () => true }));
    setMissingOwnerPolicy('refuse');

    runUnscoped(() => sessions.emit(chat.id, { type: 'token', ns: [], text: 'waiting to be saved' }));
    await sessions.flush();
    assert.deepEqual(heard, ['alice']);
    assert.throws(() => runAsOwner('bob', () => sessions.snapshot(chat.id)), /Chat not found/);

    // As at shutdown: nobody is asking.
    await transcripts.flushAll();
    const saved = await runUnscoped(async () => db.selectFrom('items').select('thread_id').execute());
    assert.deepEqual(saved, [{ thread_id: chat.id }]);

    // A run cut short is ended by the start-up sweep, which sees everyone.
    await runAsOwner('alice', () => transcripts.appendEvent(chat.id, { type: 'run_start', threadId: chat.id }));
    assert.deepEqual(await runUnscoped(() => sessions.recover()), [chat.id]);
    await db.destroy();
  });

  it('is not made for a person who does not own it', async () => {
    const db = await openDatabase();
    const threads = new ThreadStore(db);
    const sessions = new SessionStore(threads, new TranscriptStore(new DatabaseTranscripts(db), threads));
    const chat = await runAsOwner('alice', () => threads.create(null, 'm'));

    assert.throws(() => runAsOwner('bob', () => sessions.snapshot(chat.id)), /Chat not found/);
    assert.equal(sessions.loaded, 0);
    await db.destroy();
  });
});

describe('who a model authorizer is asked as', () => {
  const alice = { issuer: 'company', id: 'company:alice', sessionGeneration: '1', claims: { team: 'a' } };

  it('is the signed-in user, or the local user when nobody is acting', () => {
    assert.equal(getUser().id, 'local');
    assert.equal(runAsOwner('local', getUser).id, 'local');
    assert.equal(runAsUser(alice, getUser), alice);
  });

  it('is never the local user, or someone else, for work that is another owner’s', () => {
    const bare = { issuer: 'company', id: 'company:bob', sessionGeneration: 'no-session', claims: {} };
    assert.deepEqual(runAsOwner('company:bob', getUser), bare);
    // Another user's request is under way: their sign-in does not vouch for Bob's work.
    assert.deepEqual(
      runAsUser(alice, () => runAsOwner('company:bob', getUser)),
      bare
    );
  });
});

/** Carries messages between the servers of one test, as the database does. */
function createNotifications(): Notifications {
  const listeners = new Map<string, Set<(payload: string) => void>>();

  return {
    maxPayloadBytes: 1_000_000,
    publish: async (channel, payload) => {
      for (const listener of listeners.get(channel) ?? []) {
        setImmediate(() => listener(payload));
      }
    },
    subscribe: (channel, listener) => {
      const set = listeners.get(channel) ?? new Set();
      set.add(listener);
      listeners.set(channel, set);

      return () => void set.delete(listener);
    },
    close: async () => undefined
  };
}

describe('what arrives on its own', () => {
  it('a call from another server is carried out as the person it was made for', async () => {
    const db = await openDatabase();
    const notifications = createNotifications();
    const first = new Cluster(db, notifications, { nodeId: 'first' });
    const second = new Cluster(db, notifications, { nodeId: 'second' });
    second.serve(async () => currentOwnerId());
    setMissingOwnerPolicy('refuse');

    assert.equal(await first.call('second', 'who', [], 'alice'), 'alice');
    await first.close();
    await second.close();
    await db.destroy();
  });

  it('what a computer reports is heard as the computer’s owner', async () => {
    const registry = new RuntimeRegistry();
    const heard: string[] = [];
    registry.onEvent(() => void heard.push(currentOwnerId()));
    const { runtimeId, credential } = await registry.issue('alice', 'Laptop');
    const record = await registry.authenticate(credential);
    assert.ok(record);
    let receive: (text: string) => void = () => undefined;
    const link: Link = { send: () => undefined, close: () => undefined, onMessage: (listener) => void (receive = listener), onClose: () => undefined };
    setMissingOwnerPolicy('refuse');

    registry.accept(record, link);
    receive(JSON.stringify({ type: 'hello', apiVersion: API_VERSION, runtimeId }));
    receive(JSON.stringify({ type: 'event', channel: 'jobs', payload: encodeRpcValue({}) }));

    assert.deepEqual(heard, ['alice']);
    registry.revokeAll();
  });
});

describe('the server', () => {
  it('refuses a call with no user once it has started, and reads files and frames as the person asking', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-owner-'));
    const file = join(dir, 'file.txt');
    writeFileSync(file, 'hello');
    const { platform, events } = createNodePlatform({ appVersion: 'test' });
    const core = await bootCore({ dataDir: join(dir, 'data'), platform, events });
    const readers: string[] = [];
    const server = await startHttpServer({
      token: 'private-credential',
      handlers: core.handlers,
      events,
      blobs: core.blobs,
      locateWorkspaceFile: async () => {
        readers.push(currentOwnerId());

        return file;
      },
      handleFrameRequest: async () => new Response(currentOwnerId())
    });
    try {
      await assert.rejects(async () => core.handlers['threads:list']('nobody'), NO_USER);

      const headers = { authorization: 'Bearer private-credential' };
      const download = await fetch(`${server.url}/api/files/download?path=file.txt`, { headers });
      assert.equal(await download.text(), 'hello');
      assert.deepEqual(readers, ['local']);
      const frame = await fetch(`${server.url}/frames/anything`, { headers });
      assert.equal(await frame.text(), 'local');
    } finally {
      await server.close();
      await core.shutdown();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
