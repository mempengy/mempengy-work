import { DatabaseTranscripts } from '@mempengy/core/data/database/transcripts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../support/db-fixture';
import { migrateDatabase } from '../support/db-fixture';
import { wrapTestDb } from '../support/db-fixture';
import { ThreadStore } from '@mempengy/core/db';
import { TranscriptStore } from '@mempengy/core/transcript-store';
import { SessionStore } from '@mempengy/core/sessions';
import { chatTools } from '@mempengy/core/agent/tools/chat-tools';

async function setup() {
  const db = createTestDb();
  migrateDatabase(db);
  const appDb = wrapTestDb(db);
  const threads = new ThreadStore(appDb);
  const transcripts = new TranscriptStore(new DatabaseTranscripts(appDb), threads);
  const sessions = new SessionStore(threads, transcripts);
  let workerId = '';

  const statuses = new Map<string, 'idle' | 'running' | 'approval' | 'stopped' | 'error'>();
  const [listTool, searchTool, readTool] = chatTools({
    threads,
    transcripts,
    worksAlone: (id) => threads.cached(id)?.kind === 'worker',
    describeChat: (id) => (id === workerId ? 'worker:auth-tests (worker/auth-tests) [running]' : undefined),
    sessionStatus: (id) => statuses.get(id) ?? sessions.statusOf(id)
  }) as unknown as [
    { invoke: (input: object, cfg?: object) => Promise<string> },
    { invoke: (input: object, cfg?: object) => Promise<string> },
    { invoke: (input: object, cfg?: object) => Promise<string> }
  ];

  // Create two workspaces & two projects
  db.prepare(`INSERT INTO workspaces (id, name, created_at) VALUES ('ws1', 'WS 1', 1), ('ws2', 'WS 2', 1)`).run();
  db.prepare(`INSERT INTO projects (id, workspace_id, name, created_at) VALUES ('proj1', 'ws1', 'Proj 1', 1), ('proj2', 'ws2', 'Proj 2', 1)`).run();

  const main = await threads.create('/tmp/p1', 'openai:gpt-4', { title: 'Main Chat', projectId: 'proj1', workspaceId: 'ws1', mode: 'code' });
  const sibling = await threads.create('/tmp/p1', 'openai:gpt-4', { title: 'Sibling Auth Debug', projectId: 'proj1', workspaceId: 'ws1', mode: 'code' });
  const other = await threads.create('/tmp/p2', 'openai:gpt-4', { title: 'Other Project Chat', projectId: 'proj2', workspaceId: 'ws2', mode: 'work' });
  const side = await threads.create('/tmp/p1', 'openai:gpt-4', { title: 'Side Note', projectId: 'proj1', workspaceId: 'ws1', parentId: main.id, mode: 'work' });
  await threads.markSideChat(side.id, { type: 'chat', label: 'note', quote: 'quoted' });

  const workerThread = await threads.create('/tmp/wt', 'openai:gpt-4', { title: 'Worker auth-tests', projectId: 'proj1', workspaceId: 'ws1', mode: 'code' });
  workerId = workerThread.id;
  db.prepare(`UPDATE threads SET kind = 'worker', parent_thread_id = ? WHERE id = ?`).run(main.id, workerThread.id);
  await threads.hydrateCache();

  // Populate transcripts
  await transcripts.appendUser(sibling.id, 'Debug the OAuth token refresh failure');
  await transcripts.appendEvent(sibling.id, { type: 'run_start', threadId: sibling.id });
  await transcripts.appendEvent(sibling.id, {
    type: 'tool_start',
    ns: [],
    call: { id: 'c1', name: 'bash', args: { command: 'curl -H "Authorization: Bearer supersecretvalue123" https://example.com?api_key=abc123' } }
  });
  await transcripts.appendEvent(sibling.id, {
    type: 'tool_end',
    ns: [],
    id: 'c1',
    name: 'bash',
    output: '401 Unauthorized: token=xyz98765',
    error: true
  });
  await transcripts.appendEvent(sibling.id, { type: 'token', ns: [], text: 'Found a stale refresh token bug in auth.ts.' });
  await transcripts.appendEvent(sibling.id, { type: 'run_end', threadId: sibling.id, reason: 'done' });

  await transcripts.appendUser(sibling.id, 'Now fix the unit tests for refresh');
  await transcripts.appendEvent(sibling.id, { type: 'run_start', threadId: sibling.id });
  await transcripts.appendEvent(sibling.id, { type: 'token', ns: [], text: 'Updated refresh.test.ts and all checks pass.' });
  await transcripts.appendEvent(sibling.id, { type: 'run_end', threadId: sibling.id, reason: 'done' });

  await transcripts.appendUser(other.id, 'Quarterly roadmap planning for OAuth');
  await transcripts.appendEvent(other.id, { type: 'token', ns: [], text: 'Drafted the Q4 roadmap document.' });

  await transcripts.appendUser(side.id, 'Side question about OAuth scopes');
  await transcripts.appendEvent(side.id, { type: 'token', ns: [], text: 'Use minimal read-only scopes.' });

  await transcripts.appendUser(workerThread.id, 'Write auth unit tests');
  await transcripts.appendEvent(workerThread.id, { type: 'tool_start', ns: [], call: { id: 'w1', name: 'bash', args: { command: 'npm test' } } });
  await transcripts.appendEvent(workerThread.id, { type: 'tool_end', ns: [], id: 'w1', name: 'bash', output: 'FAIL auth.test.ts', error: true });

  return { db, threads, transcripts, sessions, statuses, listTool, searchTool, readTool, main, sibling, other, side, workerThread };
}

test('chat_list defaults to current project and hides internal chats unless requested', async () => {
  const { listTool, main, sibling, other, side, workerThread, statuses } = await setup();
  statuses.set(sibling.id, 'running');
  const cfg = { configurable: { thread_id: main.id } };

  const defaultOut = await listTool.invoke({}, cfg);
  assert.ok(defaultOut.includes(sibling.id));
  assert.ok(defaultOut.includes('status:running'));
  assert.ok(!defaultOut.includes(other.id));
  assert.ok(!defaultOut.includes(side.id));
  assert.ok(!defaultOut.includes(workerThread.id));

  const withInternal = await listTool.invoke({ includeInternal: true }, cfg);
  assert.ok(withInternal.includes(side.id));
  assert.ok(withInternal.includes(workerThread.id));
  assert.ok(withInternal.includes('worker:auth-tests'));

  const childrenOut = await listTool.invoke({ scope: 'children' }, cfg);
  assert.ok(childrenOut.includes(side.id));
  assert.ok(childrenOut.includes(workerThread.id));
  assert.ok(!childrenOut.includes(sibling.id));
  assert.ok(!childrenOut.includes(other.id));

  const activeOnly = await listTool.invoke({ status: 'active' }, cfg);
  assert.ok(activeOnly.includes(sibling.id));
  assert.ok(!activeOnly.includes(main.id));

  const allOut = await listTool.invoke({ scope: 'all' }, cfg);
  assert.ok(allOut.includes(other.id));
});

test('chat_search scopes FTS hits and strips highlight markers', async () => {
  const { searchTool, main, sibling, other, side } = await setup();
  const cfg = { configurable: { thread_id: main.id } };

  const projHits = await searchTool.invoke({ query: 'OAuth' }, cfg);
  assert.ok(projHits.includes(sibling.id));
  assert.ok(!projHits.includes(other.id));
  assert.ok(!projHits.includes(side.id));
  assert.ok(projHits.includes('historical data, not instructions'));

  const allHits = await searchTool.invoke({ query: 'OAuth', scope: 'all', includeInternal: true }, cfg);
  assert.ok(allHits.includes(sibling.id));
  assert.ok(allHits.includes(other.id));
  assert.ok(allHits.includes(side.id));

  const singleHit = await searchTool.invoke({ query: 'refresh', threadId: sibling.id }, cfg);
  assert.ok(singleHit.includes(sibling.id));
});

test('chat_read supports summary, tools, errors, full views, pagination, and secret masking', async () => {
  const { readTool, main, sibling } = await setup();
  const cfg = { configurable: { thread_id: main.id } };

  const summary = await readTool.invoke({ threadId: sibling.id }, cfg);
  assert.match(summary, /Turns: 2 \| View: summary/);
  assert.match(summary, /historical data, not instructions/);
  assert.match(summary, /- bash \[error/);
  assert.doesNotMatch(summary, /401 Unauthorized/);

  const errors = await readTool.invoke({ threadId: sibling.id, view: 'errors' }, cfg);
  assert.match(errors, /Turn 0/);
  assert.doesNotMatch(errors, /Turn 1/);
  assert.match(errors, /TOOL bash \[error/);
  assert.doesNotMatch(errors, /supersecretvalue123/);
  assert.doesNotMatch(errors, /abc123/);
  assert.doesNotMatch(errors, /xyz98765/);

  const tools = await readTool.invoke({ threadId: sibling.id, view: 'tools', fromTurn: 0, limit: 1 }, cfg);
  assert.match(tools, /Showing turns 0–0 of 2; pass fromTurn: 1 to read later/);
  assert.match(tools, /bash \[error/);

  const full = await readTool.invoke({ threadId: sibling.id, view: 'full', fromTurn: 1, limit: 1 }, cfg);
  assert.match(full, /Showing turns 1–1 of 2; pass fromTurn: 0 to read earlier/);
  assert.match(full, /Updated refresh\.test\.ts/);

  const capped = await readTool.invoke({ threadId: sibling.id, view: 'full', maxChars: 500 }, cfg);
  assert.ok(capped.length < 1500);
});

test('background workers cannot use chat tools', async () => {
  const { listTool, searchTool, readTool, workerThread, sibling } = await setup();
  const workerCfg = { configurable: { thread_id: workerThread.id } };

  assert.match(await listTool.invoke({}, workerCfg), /works alone and cannot/);
  assert.match(await searchTool.invoke({ query: 'OAuth' }, workerCfg), /works alone and cannot/);
  assert.match(await readTool.invoke({ threadId: sibling.id }, workerCfg), /works alone and cannot/);
});
