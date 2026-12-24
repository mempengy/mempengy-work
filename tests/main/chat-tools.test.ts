import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ThreadStore } from '../../src/main/db';
import { TranscriptStore } from '../../src/main/transcript-store';
import { SessionStore } from '../../src/main/sessions';
import { WorkerStore } from '../../src/main/workers/store';
import { chatTools } from '../../src/main/agent/tools/chat-tools';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function setup() {
  const db = new DatabaseSync(':memory:');
  migrateDatabase(db);
  const threads = new ThreadStore(db);
  const transcripts = new TranscriptStore(db, threads);
  const sessions = new SessionStore(threads, transcripts);
  const workers = new WorkerStore(db, mkdtempSync(join(tmpdir(), 'chat-tools-')));

  const statuses = new Map<string, 'idle' | 'running' | 'approval' | 'stopped' | 'error'>();
  const [listTool, searchTool, readTool] = chatTools({
    threads,
    transcripts,
    workers,
    sessionStatus: (id) => statuses.get(id) ?? sessions.statusOf(id)
  }) as unknown as [
    { invoke: (input: object, cfg?: object) => Promise<string> },
    { invoke: (input: object, cfg?: object) => Promise<string> },
    { invoke: (input: object, cfg?: object) => Promise<string> }
  ];

  // Create two workspaces & two projects
  db.prepare(`INSERT INTO workspaces (id, name, created_at) VALUES ('ws1', 'WS 1', 1), ('ws2', 'WS 2', 1)`).run();
  db.prepare(`INSERT INTO projects (id, workspace_id, name, created_at) VALUES ('proj1', 'ws1', 'Proj 1', 1), ('proj2', 'ws2', 'Proj 2', 1)`).run();

  const main = threads.create('/tmp/p1', 'openai:gpt-4', { title: 'Main Chat', projectId: 'proj1', workspaceId: 'ws1', mode: 'code' });
  const sibling = threads.create('/tmp/p1', 'openai:gpt-4', { title: 'Sibling Auth Debug', projectId: 'proj1', workspaceId: 'ws1', mode: 'code' });
  const other = threads.create('/tmp/p2', 'openai:gpt-4', { title: 'Other Project Chat', projectId: 'proj2', workspaceId: 'ws2', mode: 'work' });
  const side = threads.create('/tmp/p1', 'openai:gpt-4', { title: 'Side Note', projectId: 'proj1', workspaceId: 'ws1', parentId: main.id, mode: 'work' });
  threads.markSideChat(side.id, { type: 'chat', label: 'note', quote: 'quoted' });

  const workerThread = threads.create('/tmp/wt', 'openai:gpt-4', { title: 'Worker auth-tests', projectId: 'proj1', workspaceId: 'ws1', mode: 'code' });
  db.prepare(`UPDATE threads SET kind = 'worker' WHERE id = ?`).run(workerThread.id);
  db.prepare(
    `INSERT INTO workers (thread_id, parent_thread_id, name, branch, path, base_commit, status, summary, notified, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, '', 0, 1)`
  ).run(workerThread.id, main.id, 'auth-tests', 'worker/auth-tests', '/tmp/wt', 'abcdef123456', 'running');

  // Populate transcripts
  transcripts.appendUser(sibling.id, 'Debug the OAuth token refresh failure');
  transcripts.appendEvent(sibling.id, { type: 'run_start', threadId: sibling.id });
  transcripts.appendEvent(sibling.id, {
    type: 'tool_start',
    ns: [],
    call: { id: 'c1', name: 'bash', args: { command: 'curl -H "Authorization: Bearer supersecretvalue123" https://example.com?api_key=abc123' } }
  });
  transcripts.appendEvent(sibling.id, {
    type: 'tool_end',
    ns: [],
    id: 'c1',
    name: 'bash',
    output: '401 Unauthorized: token=xyz98765',
    error: true
  });
  transcripts.appendEvent(sibling.id, { type: 'token', ns: [], text: 'Found a stale refresh token bug in auth.ts.' });
  transcripts.appendEvent(sibling.id, { type: 'run_end', threadId: sibling.id, reason: 'done' });

  transcripts.appendUser(sibling.id, 'Now fix the unit tests for refresh');
  transcripts.appendEvent(sibling.id, { type: 'run_start', threadId: sibling.id });
  transcripts.appendEvent(sibling.id, { type: 'token', ns: [], text: 'Updated refresh.test.ts and all checks pass.' });
  transcripts.appendEvent(sibling.id, { type: 'run_end', threadId: sibling.id, reason: 'done' });

  transcripts.appendUser(other.id, 'Quarterly roadmap planning for OAuth');
  transcripts.appendEvent(other.id, { type: 'token', ns: [], text: 'Drafted the Q4 roadmap document.' });

  transcripts.appendUser(side.id, 'Side question about OAuth scopes');
  transcripts.appendEvent(side.id, { type: 'token', ns: [], text: 'Use minimal read-only scopes.' });

  transcripts.appendUser(workerThread.id, 'Write auth unit tests');
  transcripts.appendEvent(workerThread.id, { type: 'tool_start', ns: [], call: { id: 'w1', name: 'bash', args: { command: 'npm test' } } });
  transcripts.appendEvent(workerThread.id, { type: 'tool_end', ns: [], id: 'w1', name: 'bash', output: 'FAIL auth.test.ts', error: true });

  return { db, threads, transcripts, sessions, workers, statuses, listTool, searchTool, readTool, main, sibling, other, side, workerThread };
}

test('chat_list defaults to current project and hides internal chats unless requested', async () => {
  const { listTool, main, sibling, other, side, workerThread, statuses } = setup();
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
  const { searchTool, main, sibling, other, side } = setup();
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
  const { readTool, main, sibling } = setup();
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
  const { listTool, searchTool, readTool, workerThread, sibling } = setup();
  const workerCfg = { configurable: { thread_id: workerThread.id } };

  assert.match(await listTool.invoke({}, workerCfg), /Background workers cannot/);
  assert.match(await searchTool.invoke({ query: 'OAuth' }, workerCfg), /Background workers cannot/);
  assert.match(await readTool.invoke({ threadId: sibling.id }, workerCfg), /Background workers cannot/);
});
