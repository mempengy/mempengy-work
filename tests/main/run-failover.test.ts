// Step 3: what happens when the machine under a run goes away or another machine takes the chat over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket, { WebSocketServer } from 'ws';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { tool } from 'langchain';
import { z } from 'zod';
import { AgentService } from '@mempengy/core/agent/service';
import { runInChat } from '@mempengy/core/agent/file-stamps';
import { LeaseLostError, RunLeases, runWithLease } from '@mempengy/core/run-leases';
import { SessionStore } from '@mempengy/core/sessions';
import { createLinkPair, RemoteError, RemoteRuntime, keepAlive } from '@mempengy/core/workspace/remote';
import type { AgentEvent } from '@mempengy/shared/events';
import { makeRemoteWorkspace, UNSANDBOXED } from '../support/workspace-suite';
import { openStores } from '../support/stores';

type Remote = ReturnType<typeof makeRemoteWorkspace>;

const sleepCommand = (remote: Remote, seconds: number) =>
  remote.workspace.exec.execute(
    { command: `sleep ${seconds}`, cwd: remote.folder, env: { PATH: process.env.PATH ?? '' }, timeoutSec: 30 },
    remote.folder,
    UNSANDBOXED
  );

const asRun = <Result>(threadId: string, epoch: number, work: () => Result): Result => runInChat(threadId, () => runWithLease({ threadId, epoch }, work));

const codeOf = (outcome: unknown) => (outcome instanceof RemoteError ? outcome.code : 'ok');

test('compute refuses a request from a run whose epoch is lower than one it has seen for the chat', async () => {
  const remote = makeRemoteWorkspace();
  try {
    const read = () =>
      remote.workspace.panel.readBytes(remote.folder).then(
        () => 'ok',
        (error: unknown) => codeOf(error)
      );

    assert.notEqual(await asRun('chat', 2, read), 'stale_epoch');
    assert.equal(await asRun('chat', 1, read), 'stale_epoch');
    assert.notEqual(await asRun('chat', 2, read), 'stale_epoch', 'the current epoch still works');
    assert.notEqual(await asRun('other-chat', 1, read), 'stale_epoch', 'another chat has its own epoch');
    assert.notEqual(await read(), 'stale_epoch', 'a request that is not part of a run is never fenced');
  } finally {
    remote.close();
  }
});

test('a higher epoch takes the chat: what the older run still has going on compute is stopped', async () => {
  const remote = makeRemoteWorkspace();
  try {
    const startedAt = Date.now();
    const slow = asRun('chat', 1, () => sleepCommand(remote, 20));
    await sleep(300);
    await asRun('chat', 2, () => remote.workspace.panel.readBytes(remote.folder).catch(() => null));
    await slow.catch(() => undefined);

    assert.ok(Date.now() - startedAt < 8000, 'the old command did not run to its end');
  } finally {
    remote.close();
  }
});

test('a request past its deadline is refused, and a command is stopped when its deadline comes', async () => {
  const late = makeRemoteWorkspace();
  const limited = new RemoteRuntime({ requestDeadlineMs: 700 });
  try {
    const expired = new RemoteRuntime({ requestDeadlineMs: -1 });
    const [near, far] = createLinkPair();
    expired.attach(near);
    late.compute.attach(far);
    const refused = await expired.workspace.panel.readBytes(late.folder).catch((error: unknown) => error);
    assert.ok(refused instanceof RemoteError);
    assert.equal(refused.code, 'deadline_exceeded');
    expired.close();

    const [limitedNear, limitedFar] = createLinkPair();
    limited.attach(limitedNear);
    late.compute.attach(limitedFar);
    const startedAt = Date.now();
    await limited.workspace.exec
      .execute({ command: 'sleep 20', cwd: late.folder, env: { PATH: process.env.PATH ?? '' }, timeoutSec: 30 }, late.folder, UNSANDBOXED)
      .catch(() => undefined);

    assert.ok(Date.now() - startedAt < 8000, 'the command ended at its deadline');
  } finally {
    limited.close();
    late.close();
  }
});

test('the chats that were waiting on a computer are named when it does not come back in time', async () => {
  const remote = makeRemoteWorkspace({ graceMs: 150 });
  try {
    const gaveUp: string[][] = [];
    remote.runtime.onGaveUp((chatIds) => gaveUp.push(chatIds));
    const pending = runInChat('chat-x', () => sleepCommand(remote, 20)).catch((error: unknown) => error);
    await sleep(300);
    remote.drop();
    const outcome = await pending;

    assert.equal((outcome as Error).name, 'InterruptedError');
    assert.deepEqual(gaveUp, [['chat-x']]);
  } finally {
    remote.close();
  }
});

test('a connection that goes silent is closed by the side that keeps listening', async () => {
  const server = createServer();
  const sockets = new WebSocketServer({ server });
  const closed = new Promise<void>((resolve) => {
    sockets.on('connection', (socket) => {
      keepAlive(socket, { pingMs: 20, silenceMs: 120 });
      socket.once('close', () => resolve());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // A client that answers pings, and one that has gone deaf (no pong, as for a machine that fell asleep).
  const healthy = new WebSocket(url);
  await new Promise((resolve) => healthy.once('open', resolve));
  await sleep(400);
  assert.equal(healthy.readyState, WebSocket.OPEN, 'a connection that answers is left alone');
  healthy.close();

  const deaf = new WebSocket(url, { autoPong: false });
  await new Promise((resolve) => deaf.once('open', resolve));
  const startedAt = Date.now();
  await closed;

  assert.ok(Date.now() - startedAt < 3000, 'the dead connection was closed after its silence');
  deaf.terminate();
  sockets.close();
  server.close();
});

test('a loop that lost the chat writes nothing more to its transcript', async () => {
  const { appDb, threads, transcripts } = openStores();
  const thread = await threads.create(null, 'm');
  let clock = 1_000;
  const old = new RunLeases(appDb, { holderId: 'old', ttlMs: 100, now: () => clock });
  const next = new RunLeases(appDb, { holderId: 'next', ttlMs: 100, now: () => clock });
  const epoch = await old.acquire(thread.id);
  const staleRun = { threadId: thread.id, epoch };

  await runWithLease(staleRun, () => transcripts.appendEvent(thread.id, { type: 'run_start', threadId: thread.id }));
  clock += 500;
  const newEpoch = await next.acquire(thread.id);
  assert.equal(newEpoch, epoch + 1);

  await assert.rejects(
    runWithLease(staleRun, () => transcripts.appendEvent(thread.id, { type: 'run_end', threadId: thread.id, reason: 'done' })),
    LeaseLostError
  );
  await runWithLease({ threadId: thread.id, epoch: newEpoch }, () =>
    transcripts.appendEvent(thread.id, { type: 'run_end', threadId: thread.id, reason: 'stopped' })
  );
  const stored = await transcripts.load(thread.id);
  const events = stored.map((item) => (item.kind === 'event' ? item.event.type : item.kind));

  assert.deepEqual(events, ['run_start', 'run_end'], 'the refused write left nothing behind');
  const last = stored.at(-1);
  assert.equal(last?.kind === 'event' && last.event.type === 'run_end' && last.event.reason, 'stopped');
});

test('startup leaves a run another server is running, and ends one that was cut off as lost, ready to resume', async () => {
  const { appDb, threads, transcripts, findOrphans } = openStores();
  let clock = 1_000;
  const leasesOf = (holderId: string) => new RunLeases(appDb, { holderId, ttlMs: 100, now: () => clock });
  const thread = await threads.create(null, 'm');
  const first = new SessionStore(threads, transcripts, undefined, leasesOf('first'));
  await first.user(thread.id, 'q', { attachments: [], checkpointId: null });
  first.emit(thread.id, { type: 'run_start', threadId: thread.id });
  await first.flush(thread.id);
  const running = await leasesOf('first').acquire(thread.id);
  assert.equal(running, 1);

  const second = new SessionStore(threads, transcripts, undefined, leasesOf('second'));
  assert.deepEqual(await second.recover(findOrphans), [], 'the first server still holds the chat');

  clock += 500;
  assert.deepEqual(await second.recover(findOrphans), [thread.id]);
  await second.ensure(thread.id);
  const { state } = second.snapshot(thread.id);
  assert.equal(state.status, 'stopped');
  assert.equal(state.isLost, true);
  const saved = await transcripts.load(thread.id);
  assert.equal(
    saved.some((item) => item.kind === 'event' && item.event.type === 'run_end' && item.event.cause === 'lost'),
    true
  );

  // The first server comes back and tries to go on writing as the run it was: refused.
  await assert.rejects(
    runWithLease({ threadId: thread.id, epoch: running }, () => transcripts.appendEvent(thread.id, { type: 'run_end', threadId: thread.id, reason: 'done' })),
    LeaseLostError
  );
});

class Scripted extends BaseChatModel {
  calls = 0;
  _llmType() {
    return 'scripted';
  }

  bindTools() {
    return this;
  }

  async _generate() {
    return { generations: [{ message: new AIMessageChunk({ content: 'done' }), text: 'done' }] };
  }

  async *_streamResponseChunks(): AsyncGenerator<ChatGenerationChunk> {
    const first = this.calls++ === 0;
    const message = first
      ? new AIMessageChunk({ content: '', tool_call_chunks: [{ id: 'c1', name: 'slow', args: '{}', index: 0 }] })
      : new AIMessageChunk({ content: 'finished' });
    yield new ChatGenerationChunk({ text: typeof message.content === 'string' ? message.content : '', message });
  }
}

const slow = tool(
  async () => {
    await sleep(600);

    return 'slept';
  },
  { name: 'slow', description: 'slow', schema: z.object({}) }
);

function leasedRun(leases: RunLeases) {
  const service = new AgentService({ resolveModel: () => new Scripted({}), tools: () => [slow], leases });
  const events: AgentEvent[] = [];

  return { service, events, run: () => service.send({ threadId: 'T', workspace: process.cwd(), model: 'x', permission: 'auto' }, 'go', (e) => events.push(e)) };
}

test('a run takes the chat first, is refused while another server has it, and ends as cut off when the chat is taken from it', async () => {
  const { appDb } = openStores();
  const rival = new RunLeases(appDb, { holderId: 'rival', ttlMs: 60 });
  const mine = new RunLeases(appDb, { holderId: 'mine', ttlMs: 60 });

  const held = await rival.hold('T', () => undefined);
  const refused = leasedRun(mine);
  await refused.run();
  assert.ok(
    refused.events.some((e) => e.type === 'error'),
    'told that another server is running this chat'
  );
  assert.ok(!refused.events.some((e) => e.type === 'run_start'));
  await held.release();

  const normal = leasedRun(mine);
  await normal.run();
  assert.deepEqual(normal.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
  assert.equal(await rival.isHeldElsewhere('T'), false, 'let go at the end');

  const taken = leasedRun(mine);
  const running = taken.run();
  await sleep(200);
  await appDb
    .updateTable('run_leases')
    .set({ holder_id: 'rival', epoch: 99, expires_at: Date.now() + 10_000 })
    .where('thread_id', '=', 'T')
    .execute();
  await running;
  assert.deepEqual(taken.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'stopped', cause: 'lost' });
});
