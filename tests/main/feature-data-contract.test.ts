// The features' data operations, reached as they will be from another machine (everything encoded and decoded), by two users of one
// installation: another user's ID gives nothing and changes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLoopbackData } from '@mempengy/core/data/loopback';
import type { HostDeps } from '@mempengy/core/contrib-host/host';
import type { MainFeature } from '@mempengy/core/contrib-host/types';
import { computerData } from '@mempengy/features/computer/data';
import { workerData } from '@mempengy/features/worker/data';
import { huddleData } from '@mempengy/features/huddle/data';
import { huddleMain } from '@mempengy/features/huddle/main';
import { codeReviewData } from '@mempengy/features/code-review/data';
import { codeReviewMain } from '@mempengy/features/code-review/main';
import { visualsData } from '@mempengy/features/visuals/data';
import { computerMain } from '@mempengy/features/computer/main';
import { workerMain } from '@mempengy/features/worker/main';
import { visualsMain } from '@mempengy/features/visuals/main';
import { startControlPlane } from '../support/control-plane';
import { installation } from '../support/feature-setup';
import { throughContainers } from '../support/through-containers';

const ALICE = 'alice';
const BOB = 'bob';

/** How a feature's calls reach its data half, and where its tables are. */
type Connect = () => Promise<Partial<HostDeps>>;

const connections: Record<string, Connect> = {
  // A connector that sends every call through an encoded request, as its owner's.
  loopback: async () => ({ connectData: (table, implementation, ownerOfRequest) => createLoopbackData(table, implementation, ownerOfRequest) }),
  container: async () => {
    const plane = await startControlPlane('contract_features');

    return { connectData: throughContainers(plane), openDatabase: plane.openFeature };
  }
};

async function setUpBoth(connect: Connect, feature: MainFeature, more: () => Partial<HostDeps> = () => ({})) {
  const app = installation();
  const connected = await connect();
  const alice = await app.setUp(ALICE, feature, { ...connected, ...more() });
  const bob = await app.setUp(BOB, feature, { ...connected, ...more() });

  return {
    alice,
    bob,
    close: async () => {
      await alice.close();
      await bob.close();
    }
  };
}

for (const [name, connect] of Object.entries(connections)) {
  test(`${name}: visuals: what one user showed is nobody else’s to read, list or remove`, async () => {
    const core = { frames: { serve: () => undefined }, transcripts: { mentions: () => false } } as never;
    const { alice, bob, close } = await setUpBoth(connect, visualsMain, () => ({ core }));
    const hers = alice.context.dataClient(visualsData.operations);
    const his = bob.context.dataClient(visualsData.operations);
    const bytes = new Uint8Array([0, 1, 2, 255]);
    const id = await alice.run(() => hers.shown.add('chat', [{ name: 'a.png', bytes }]));

    assert.deepEqual(await bob.run(() => his.shown.list()), []);
    assert.equal(await bob.run(() => his.shown.file(id, 'a.png')), null);
    await bob.run(() => his.shown.remove([id]));
    await assert.rejects(async () => bob.run(() => hers.shown.list()), /another user/);

    assert.deepEqual(await alice.run(() => hers.shown.list()), [{ id, threadId: 'chat' }]);
    assert.deepEqual(await alice.run(() => hers.shown.file(id, 'a.png')), bytes);
    await alice.run(() => hers.shown.remove([id]));
    assert.equal(await alice.run(() => hers.shown.file(id, 'a.png')), null);
    await close();
  });

  test(`${name}: computer: what one user allowed a chat is nobody else’s`, async () => {
    // Only the data is in question, so the working half is left out.
    const feature: MainFeature = { manifest: computerMain.manifest, dataHalf: computerData, setup: () => ({}) };
    const { alice, bob, close } = await setUpBoth(connect, feature);
    const hers = alice.context.dataClient(computerData.operations);
    const his = bob.context.dataClient(computerData.operations);
    await alice.run(() => hers.access.allow('chat'));
    await alice.run(() => hers.access.allowApps('chat', ['terminal']));

    assert.deepEqual(await bob.run(() => his.access.list()), []);
    await bob.run(() => his.access.forget(['chat']));
    // The same chat ID is another row of his, or refused: never hers.
    await bob.run(() => his.access.allowApps('chat', ['finder'])).catch(() => undefined);

    assert.deepEqual(await alice.run(() => hers.access.list()), [{ threadId: 'chat', isAllowed: true, apps: ['terminal'] }]);
    await alice.run(() => hers.access.forget(['chat']));
    assert.deepEqual(await alice.run(() => hers.access.list()), []);
    await close();
  });

  test(`${name}: worker: one user’s workers are nobody else’s to see, change or drop`, async () => {
    const feature: MainFeature = { manifest: workerMain.manifest, dataHalf: workerData, setup: () => ({}) };
    const { alice, bob, close } = await setUpBoth(connect, feature);
    const hers = alice.context.dataClient(workerData.operations);
    const his = bob.context.dataClient(workerData.operations);
    const worker = { threadId: 'child', parentThreadId: 'parent', name: 'docs', branch: 'b', path: '/nowhere', baseCommit: 'abc' };
    const kept = { ...worker, status: 'running' as const, summary: '', notified: 0, createdAt: 1 };
    await alice.run(() => hers.workers.register(kept));

    assert.deepEqual(await bob.run(() => his.workers.list()), []);
    await bob.run(() => his.workers.change('child', { status: 'discarded', summary: 'gone' }));
    await bob.run(() => his.workers.interrupt(['child']));
    await bob.run(() => his.workers.markTold(['child']));
    await bob.run(() => his.workers.forget('parent'));
    await bob.run(() => his.workers.forget('child'));

    assert.deepEqual(await alice.run(() => hers.workers.list()), [kept]);
    await alice.run(() => hers.workers.interrupt(['child']));
    const [after] = await alice.run(() => hers.workers.list());
    assert.equal(after.status, 'interrupted');
    await alice.run(() => hers.workers.forget('parent'));
    assert.deepEqual(await alice.run(() => hers.workers.list()), []);
    await close();
  });

  test(`${name}: huddle: another user’s IDs give nothing and change nothing`, async () => {
    const feature: MainFeature = { manifest: huddleMain.manifest, dataHalf: huddleData, setup: () => ({}) };
    const { alice, bob, close } = await setUpBoth(connect, feature);
    const hers = alice.context.dataClient(huddleData.operations);
    const his = bob.context.dataClient(huddleData.operations);
    const huddle = { id: 'h', thread_id: 'chat', status: 'running' as const, goal: 'g', budget_tokens: 1, started_at: 1, ended_at: null, summary: '' };
    await alice.run(async () => {
      await hers.huddles.add(huddle);
      await hers.focus.set('chat', 'critic');
      await hers.hats.add({ id: 'mine', name: 'n', initials: 'n', color: 1, short: '', prompt: 'p', avatar: null, model: null, created_at: 1 });
      await hers.teams.add({ id: 'team', name: 'n', hat_ids: '[]', created_at: 1 });
    });
    const before = await alice.run(() => hers.rows.load());

    const seen = await bob.run(() => his.rows.load());
    assert.deepEqual(Object.values(seen).flat(), []);
    await bob.run(async () => {
      await his.huddles.change('h', { status: 'ended', summary: 'taken' });
      await his.focus.set('chat', null);
      await his.hats.remove('mine');
      await his.teams.change('team', 'taken', '[]');
      await his.teams.remove('team');
      await his.rows.dropChat('chat');
      await his.rows.sweep([]);
    });

    assert.deepEqual(await alice.run(() => hers.rows.load()), before);
    await close();
  });

  test(`${name}: code review: another user’s review, thread and note give nothing and change nothing`, async () => {
    const feature: MainFeature = { manifest: codeReviewMain.manifest, dataHalf: codeReviewData, setup: () => ({}) };
    const { alice, bob, close } = await setUpBoth(connect, feature);
    const hers = alice.context.dataClient(codeReviewData.operations);
    const his = bob.context.dataClient(codeReviewData.operations);
    const input = { id: 'git:/r:a..b', source: 'git' as const, title: 't', repoPath: '/r', hostId: null, repoSlug: null, externalId: null };
    const session = { ...input, baseRef: 'a', headRef: 'b' };
    const { thread, note } = await alice.run(async () => {
      await hers.sessions.open(session);

      return {
        thread: await hers.threads.create({ sessionId: session.id, filePath: 'a.ts', side: 'new', lineStart: 1, body: 'mine' }),
        note: await hers.notes.add({ sessionId: session.id, filePath: 'a.ts', side: 'new', line: 1, role: 'user', body: 'private' })
      };
    });
    const before = await alice.run(() => hers.backup.export());

    await bob.run(async () => {
      assert.equal(await his.sessions.get(session.id), null);
      assert.deepEqual(await his.sessions.list(), []);
      assert.deepEqual(await his.sessions.setFileViewed(session.id, 'a.ts', true), []);
      assert.deepEqual(await his.threads.list(session.id), []);
      assert.deepEqual(await his.notes.list(session.id), []);
      assert.equal(await his.notes.change(note.id, { body: 'taken' }), null);
      await his.notes.dismiss(note.id);
      await assert.rejects(() => his.threads.reply(thread.id, 'taken', 'user'), /not found/);
      await assert.rejects(() => his.threads.setResolved(thread.id, true), /not found/);
      assert.deepEqual(await his.threads.deleteComment(thread.id, thread.comments[0].id), { threadDeleted: false });
    });

    assert.deepEqual(await alice.run(() => hers.backup.export()), before);
    await close();
  });

  test(`${name}: code review: a review left open before a restart can still be acted on, by its owner only`, async () => {
    const repository = mkdtempSync(join(tmpdir(), 'pengy-review-restart-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test User');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(repository, 'a.txt'), 'one\n');
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    writeFileSync(join(repository, 'a.txt'), 'two\n');
    const app = installation();
    const connected = await connect();
    const before = await app.setUp(ALICE, codeReviewMain, connected);
    const review = await before.call<{ session: { id: string } }>('loadGitDiff', { repoPath: repository, baseRef: 'HEAD', headRef: '__WORKING_TREE__' });
    await before.close();

    const again = await app.setUp(ALICE, codeReviewMain, connected);
    const bob = await app.setUp(BOB, codeReviewMain, connected);
    const comment = { sessionId: review.session.id, filePath: 'a.txt', side: 'new', lineStart: 1, lineEnd: 1, body: 'still here' };
    await assert.rejects(() => bob.call('createComment', comment), /Open the diff first/);
    const thread = await again.call<{ comments: { body: string }[] }>('createComment', comment);
    assert.equal(thread.comments[0].body, 'still here');
    await again.close();
    await bob.close();
  });
}
