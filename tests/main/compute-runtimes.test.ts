import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { storageRegistry } from '@mempengy/core/storage';
import { openAppDatabase, type AppDb } from '@mempengy/core/domains';
import { createDatabaseRuntimeStore } from '@mempengy/core/compute-store';
import { runAsOwner } from '@mempengy/core/ownership';
import { RuntimeRegistry } from '@mempengy/core/workspace/remote';
import { computeHandlers } from '@mempengy/core/ipc/compute';

describe('compute runtimes in the database', () => {
  let db: AppDb;

  before(async () => {
    db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
  });

  after(() => db.destroy());

  it('keeps only a hash of the secret, and the credential works after a restart', async () => {
    const first = new RuntimeRegistry({}, createDatabaseRuntimeStore(db));
    const { runtimeId, credential } = await first.issue('alice', 'Work laptop');
    const secret = credential.split('.')[1];
    const rows = await runAsOwner('alice', () => db.selectFrom('compute_runtimes').selectAll().execute());

    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).includes(secret), 'the secret itself is not stored');

    const second = new RuntimeRegistry({}, createDatabaseRuntimeStore(db));
    await second.load();
    assert.deepEqual(
      second.list('alice').map((runtime) => [runtime.runtimeId, runtime.label, runtime.isConnected]),
      [[runtimeId, 'Work laptop', false]]
    );
    const known = await second.authenticate(credential);
    assert.equal(known?.ownerId, 'alice');
    assert.equal(await second.authenticate(`${credential}x`), null);
  });

  it('shows each owner only their own runtimes, and lets only the owner remove one', async () => {
    const registry = new RuntimeRegistry({}, createDatabaseRuntimeStore(db));
    const { runtimeId, credential } = await registry.issue('bob', 'Bob desktop');

    assert.deepEqual(registry.list('carol'), []);
    assert.equal(await registry.revoke(runtimeId, 'carol'), false);
    assert.ok(await registry.authenticate(credential));
    assert.equal(await registry.revoke(runtimeId, 'bob'), true);
    assert.equal(await registry.authenticate(credential), null);
    const remaining = await runAsOwner('bob', () => db.selectFrom('compute_runtimes').select('id').where('id', '=', runtimeId).execute());
    assert.equal(remaining.length, 0);
  });

  it('serves a workspace by its own runtime first, then by one for all workspaces, and by this machine when none match', async () => {
    const registry = new RuntimeRegistry({}, createDatabaseRuntimeStore(db));
    const all = await registry.issue('dana', 'all workspaces');
    const bound = await registry.issue('dana', 'one workspace', 'ws-1');

    assert.equal(registry.runtimeFor('dana', 'ws-1'), registry.runtimeFor('dana', 'ws-1'));
    const forWs1 = registry.runtimeFor('dana', 'ws-1');
    const forWs2 = registry.runtimeFor('dana', 'ws-2');
    assert.notEqual(forWs1, forWs2, 'ws-1 has its own runtime; ws-2 uses the one for all');
    assert.equal(registry.runtimeFor('dana', 'ws-2'), registry.runtimeFor('dana'));
    assert.equal(registry.runtimeFor('erin', 'ws-1'), undefined, 'an owner with no runtime is served by this machine');

    await registry.revoke(all.runtimeId, 'dana');
    assert.equal(registry.runtimeFor('dana', 'ws-2'), undefined, 'a runtime bound to ws-1 never serves ws-2');
    assert.ok(registry.runtimeFor('dana', 'ws-1'));
    await registry.revoke(bound.runtimeId, 'dana');
  });
});

describe('the computer channels', () => {
  const handlers = (registry: RuntimeRegistry) =>
    computeHandlers({ runtimes: registry } as unknown as Parameters<typeof computeHandlers>[0]) as unknown as Record<
      string,
      (e: unknown, ...args: unknown[]) => unknown
    >;

  it('join, list and remove act for the signed-in user only, and the token is traded once for the computer', async () => {
    const registry = new RuntimeRegistry();
    const channel = handlers(registry);
    const invited = (await runAsOwner('alice', () => channel['compute:join']({}, ' Work laptop ', 'ws-1'))) as { joinToken: string };

    assert.match(invited.joinToken, /^pgj_/);
    assert.deepEqual(await runAsOwner('alice', () => channel['compute:list']({})), [], 'nothing is listed until a computer uses the token');
    const joined = (await registry.redeemJoinToken(invited.joinToken))!;
    assert.match(joined.credential, /^pgc_/);
    assert.equal(await registry.redeemJoinToken(invited.joinToken), null, 'a token works once');
    const listed = (await runAsOwner('alice', () => channel['compute:list']({}))) as { label: string; workspaceId: string; isConnected: boolean }[];
    assert.deepEqual(
      listed.map((runtime) => [runtime.label, runtime.workspaceId, runtime.isConnected]),
      [['Work laptop', 'ws-1', false]]
    );
    assert.ok(!JSON.stringify(listed).includes(joined.credential), 'the list never carries the credential');
    assert.deepEqual(await runAsOwner('bob', () => channel['compute:list']({})), []);
    assert.equal(await runAsOwner('bob', () => channel['compute:remove']({}, joined.runtimeId)), false);
    assert.equal(await runAsOwner('alice', () => channel['compute:remove']({}, joined.runtimeId)), true);
    await assert.rejects(
      runAsOwner('alice', async () => channel['compute:join']({}, '   ')),
      /Give the computer a name/
    );
  });
});
