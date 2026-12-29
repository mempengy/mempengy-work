import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppDb } from '@mempengy/core/domains';
import type { ThreadStore } from '@mempengy/core/db';
import type { TranscriptStore } from '@mempengy/core/transcript-store';
import { openStores, artifactsOn, saverOn } from '../../tests/support/stores';
import type { ArtifactStore } from '@mempengy/core/artifacts';
import { DatabaseComments } from '@mempengy/core/data/database/comments';
import type { DatabaseSaver } from '@mempengy/core/agent/checkpointer';

/** The stores over one database, and the thread the forks and rewinds start from. */
interface Fixture {
  appDb: AppDb;
  threads: ThreadStore;
  transcripts: TranscriptStore;
  artifacts: ArtifactStore;
  comments: DatabaseComments;
  saver: DatabaseSaver;
  src: Awaited<ReturnType<ThreadStore['create']>>;
}

/** Seeds a 3-turn conversation with chained LangGraph checkpoints, and a commented artifact. */
async function seedSource({ artifacts, comments, saver, src, transcripts }: Fixture) {
  // Turn 0
  await transcripts.appendUser(src.id, 'First question', { attachments: [], checkpointId: null });
  const cp1Cfg = await saver.put(
    { configurable: { thread_id: src.id, checkpoint_ns: '' } },
    { v: 1, id: 'cp-1', ts: '2026-01-01T00:00:01Z', channel_values: { turn: 1 }, channel_versions: {}, versions_seen: {}, pending_sends: [] },
    { source: 'loop', step: 1, writes: null }
  );
  await saver.putWrites({ configurable: { thread_id: src.id, checkpoint_ns: '', checkpoint_id: 'cp-1' } }, [['messages', 'a1']], 'task-1');
  await transcripts.appendEvent(src.id, { type: 'token', ns: [], text: 'First answer' });
  await transcripts.appendEvent(src.id, { type: 'run_end', threadId: src.id, reason: 'done' });
  assert.equal(await saver.latestCheckpointId(src.id), 'cp-1');

  // Turn 1
  await transcripts.appendUser(src.id, 'Second question', { attachments: [], checkpointId: await saver.latestCheckpointId(src.id) });
  await saver.put(
    { configurable: { thread_id: src.id, checkpoint_ns: '', checkpoint_id: cp1Cfg.configurable?.checkpoint_id } },
    { v: 1, id: 'cp-2', ts: '2026-01-01T00:00:02Z', channel_values: { turn: 2 }, channel_versions: {}, versions_seen: {}, pending_sends: [] },
    { source: 'loop', step: 2, writes: null }
  );
  // Sub-agent checkpoint under turn 1
  await saver.put(
    { configurable: { thread_id: src.id, checkpoint_ns: 'tools:sub1' } },
    { v: 1, id: 'cp-sub-1', ts: '2026-01-01T00:00:02Z', channel_values: { sub: true }, channel_versions: {}, versions_seen: {}, pending_sends: [] },
    { source: 'loop', step: 1, writes: null }
  );
  await transcripts.appendEvent(src.id, { type: 'token', ns: [], text: 'Second answer' });
  await transcripts.appendEvent(src.id, { type: 'run_end', threadId: src.id, reason: 'done' });

  // Turn 2
  await transcripts.appendUser(src.id, 'Third question', { attachments: [], checkpointId: await saver.latestCheckpointId(src.id) });
  await saver.put(
    { configurable: { thread_id: src.id, checkpoint_ns: '', checkpoint_id: 'cp-2' } },
    { v: 1, id: 'cp-3', ts: '2026-01-01T00:00:03Z', channel_values: { turn: 3 }, channel_versions: {}, versions_seen: {}, pending_sends: [] },
    { source: 'loop', step: 3, writes: null }
  );
  await transcripts.appendEvent(src.id, { type: 'token', ns: [], text: 'Third answer' });
  await transcripts.appendEvent(src.id, { type: 'run_end', threadId: src.id, reason: 'done' });

  // Artifacts & comments on source thread
  const doc = await artifacts.create(src.id, 'Brief', '# Brief\n\nVersion 1');
  await artifacts.write(src.id, doc.id, { title: 'Brief', markdown: '# Brief\n\nVersion 2' });
  const cRoot = await comments.add(src.id, doc.id, { quote: 'Version 2', body: 'Tighten this', author: 'user' });
  await comments.reply(src.id, cRoot.id, 'Will do', 'persona');

  return doc;
}

async function checkUserRows({ src, transcripts }: Fixture) {
  // Verify userRow lookups
  assert.equal((await transcripts.userRow(src.id, 0))?.text, 'First question');
  assert.equal((await transcripts.userRow(src.id, 0))?.checkpointId, null);
  assert.equal((await transcripts.userRow(src.id, 1))?.text, 'Second question');
  assert.equal((await transcripts.userRow(src.id, 1))?.checkpointId, 'cp-1');
  assert.equal((await transcripts.userRow(src.id, 2))?.text, 'Third question');
  assert.equal((await transcripts.userRow(src.id, 2))?.checkpointId, 'cp-2');
  assert.equal(await transcripts.userRow(src.id, 3), null);
}

async function checkSideChat({ threads, artifacts, comments, saver, src, transcripts }: Fixture) {
  // A side chat gets the graph context through the chosen user turn, but starts with its own visible transcript.
  const sideBoundary = (await transcripts.userRow(src.id, 2))!;
  const side = await threads.clone(src.id, { title: 'Side chat · User message 3', titleSource: 'provisional' });
  await saver.copyThread(src.id, side.id, sideBoundary.checkpointId);
  const sideDocMap = await artifacts.copyThread(src.id, side.id);
  await comments.copyThread(src.id, side.id, [...sideDocMap]);
  await threads.markSideChat(side.id, { type: 'chat', label: 'User message 3', quote: 'Third question' });
  const sideMessageId = await transcripts.appendUser(side.id, 'When is it billed?');
  assert.equal((await threads.get(side.id))?.title, 'Side chat · User message 3', 'the first message does not rename a side chat');
  assert.equal(await threads.setGeneratedTitle(side.id, 'Clarify the billing timeline'), true);
  await transcripts.truncateFromItem(side.id, sideMessageId);
  assert.equal(await threads.setGeneratedTitle(side.id, 'Another title'), false, 'a generated title replaces the source label only once');
  assert.equal(side.parentId, src.id);
  assert.equal(await threads.resourceThreadId(side.id), src.id);
  assert.ok(!(await threads.list()).some((thread) => thread.id === side.id), 'side chats are not listed as full tasks');
  assert.equal((await transcripts.load(side.id)).length, 0, 'parent context stays hidden from the side chat transcript');
  assert.equal(await saver.latestCheckpointId(side.id), 'cp-2', 'the child inherits context through the selected point');
  assert.equal((await threads.sideChats(src.id))[0].source.quote, 'Third question');
  assert.equal((await threads.sideChats(src.id))[0].thread.title, 'Clarify the billing timeline');
  assert.equal((await threads.sideChats(src.id))[0].thread.id, side.id);
}

async function checkMidFork({ threads, artifacts, comments, saver, src, transcripts }: Fixture, doc: { id: number }) {
  // --- Fork up to end of turn 0 (before turn 1) ---
  const nextAfter0 = (await transcripts.userRow(src.id, 1))!;
  const forkMid = await threads.clone(src.id);
  await transcripts.copy(src.id, forkMid.id, nextAfter0.id);
  assert.equal(forkMid.parentId, src.id);
  assert.equal(forkMid.projectId, 'proj-1');
  assert.equal(forkMid.title, 'Initial chat (fork)');
  await saver.copyThread(src.id, forkMid.id, nextAfter0.checkpointId);
  const midDocMap = await artifacts.copyThread(src.id, forkMid.id);
  await comments.copyThread(src.id, forkMid.id, [...midDocMap]);

  const midItems = await transcripts.load(forkMid.id);
  assert.equal(midItems.filter((i) => i.kind === 'user').length, 1);
  assert.equal(await saver.latestCheckpointId(forkMid.id), 'cp-1');
  const midCp = await saver.getTuple({ configurable: { thread_id: forkMid.id } });
  assert.equal(midCp?.checkpoint.id, 'cp-1');
  assert.equal(midCp?.pendingWrites?.length, 1);
  assert.equal((await artifacts.list(forkMid.id)).length, 1);
  const forkDocId = (await artifacts.list(forkMid.id))[0].id;
  assert.notEqual(forkDocId, doc.id);
  assert.equal((await artifacts.versions(forkMid.id, forkDocId)).length, 1);
  const forkComments = await comments.list(forkMid.id, forkDocId);
  assert.equal(forkComments.length, 2);
  assert.equal(forkComments[1].parentId, forkComments[0].id);

  // Mutating forked artifact does not affect source artifact
  await artifacts.write(forkMid.id, forkDocId, { title: 'Brief', markdown: '# Brief\n\nForked edit' });
  assert.equal((await artifacts.get(src.id, doc.id))?.markdown, '# Brief\n\nVersion 2\n');

  return forkMid;
}

async function checkFullFork({ threads, transcripts, saver, src }: Fixture, forkMid: { id: string }) {
  // --- Full fork (no duplicate "(fork) (fork)") ---
  const forkFull = await threads.clone(forkMid.id);
  await transcripts.copy(forkMid.id, forkFull.id);
  assert.equal(forkFull.title, 'Initial chat (fork)');
  await saver.copyThread(src.id, forkFull.id);
  assert.equal(await saver.latestCheckpointId(forkFull.id), 'cp-3');

  return forkFull;
}

async function checkRewind({ saver, src, transcripts, appDb }: Fixture, forkMid: { id: string }, forkFull: { id: string }) {
  // --- Rewind source thread to before turn 1 ---
  const row1 = (await transcripts.userRow(src.id, 1))!;
  await saver.truncateTo(src.id, row1.checkpointId ?? null);
  await transcripts.truncateFromItem(src.id, row1.id);

  const afterRewind = await transcripts.load(src.id);
  assert.equal(afterRewind.filter((i) => i.kind === 'user').length, 1);
  assert.equal(await saver.latestCheckpointId(src.id), 'cp-1');
  // Sub-agent checkpoint from turn 1 should also be pruned
  const subCount = await appDb
    .selectFrom('lg_checkpoints')
    .select((eb) => eb.fn.countAll().as('n'))
    .where('thread', '=', src.id)
    .where('ns', '!=', '')
    .executeTakeFirstOrThrow();
  assert.equal(Number(subCount.n), 0);

  // Reopen the saver to check the persisted state against memory.
  const reloadedSaver = saverOn(appDb);
  const sourceTuple = await reloadedSaver.getTuple({ configurable: { thread_id: src.id } });
  assert.equal(sourceTuple?.checkpoint.id, 'cp-1');
  const midTuple = await reloadedSaver.getTuple({ configurable: { thread_id: forkMid.id } });
  assert.equal(midTuple?.checkpoint.id, 'cp-1');
  const fullTuple = await reloadedSaver.getTuple({ configurable: { thread_id: forkFull.id } });
  assert.equal(fullTuple?.checkpoint.id, 'cp-3');
}

async function checkRewindToStart({ saver, src, transcripts }: Fixture) {
  // --- Rewind source thread to turn 0 (clears everything) ---
  const row0 = (await transcripts.userRow(src.id, 0))!;
  await saver.truncateTo(src.id, null);
  await transcripts.truncateFromItem(src.id, row0.id);
  assert.equal((await transcripts.load(src.id)).length, 0);
  assert.equal(await saver.latestCheckpointId(src.id), null);
  assert.equal(await saver.getTuple({ configurable: { thread_id: src.id } }), undefined);
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-rf-'));
  const dbPath = join(dir, 'test.db');
  const { db, appDb, threads, transcripts } = openStores(dbPath);
  const artifacts = artifactsOn(appDb);
  const comments = new DatabaseComments(appDb);
  const saver = saverOn(appDb);

  const src = await threads.create('/tmp/ws', 'openai:gpt-4o', { title: 'Initial chat', projectId: 'proj-1' });
  assert.equal(await saver.latestCheckpointId(src.id), null);
  const fixture = { appDb, threads, transcripts, artifacts, comments, saver, src };

  const doc = await seedSource(fixture);
  await checkUserRows(fixture);
  await checkSideChat(fixture);
  const forkMid = await checkMidFork(fixture, doc);
  const forkFull = await checkFullFork(fixture, forkMid);
  await checkRewind(fixture, forkMid, forkFull);
  await checkRewindToStart(fixture);

  db.close();
  console.log('test-rewind-fork: OK');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
