// A call that waits for a session must not keep one of the few connections a browser opens to a server.
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storageRegistry } from '@mempengy/core/storage';
import { EventHub } from '@mempengy/core/platform';
import { startHttpServer } from '@mempengy/server/http-server';
import { LATE_ANSWER_HEADER, type RpcReply, type RpcResponse } from '@mempengy/shared/transport';
import { LateAnswers } from '@mempengy/ui/transport/late-answers';
import { createWebTransport } from '@mempengy/ui/transport/web-transport';
import { until } from '../support/event-socket';

const token = 'late-answers-token';
const waiting = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
const events = new EventHub();
let running: Awaited<ReturnType<typeof startHttpServer>>;

before(async () => {
  running = await startHttpServer(
    {
      token,
      events,
      blobs: storageRegistry.createLazyBlobStore(`file:${mkdtempSync(join(tmpdir(), 'pengy-late-'))}`),
      handlers: {
        'test:wait': (_sender, name) => new Promise((resolve, reject) => waiting.set(String(name), { resolve, reject })),
        'test:now': () => 'now'
      },
      host: { name: 'Late', mode: 'server', auth: 'token', version: '0.1.0', capabilities: [] }
    },
    0,
    '127.0.0.1'
  );
});

after(() => running.close());

/** A window whose event connection is open. */
async function openWindow() {
  const transport = createWebTransport({ baseUrl: running.url, token });
  const call = (channel: string, ...args: unknown[]) => transport.invoke(channel as never, ...(args as never)) as Promise<unknown>;
  await until(() => events.push(transport.clientId, 'places:changed', null));

  return { call, close: () => transport.close() };
}

const post = (headers: Record<string, string>, name: string) =>
  fetch(`${running.url}/api/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers },
    body: JSON.stringify({ channel: 'test:wait', args: [name] })
  });

it('lets the request of a slow call go, and brings the answer or the failure later', async () => {
  const { call, close } = await openWindow();
  const calls = ['a', 'b'].map((name) => call('test:wait', name));
  const failed = assert.rejects(calls[1], /no such chat/);
  // Longer than a request is held.
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(await call('test:now'), 'now');
  waiting.get('a')!.resolve({ bytes: new Uint8Array([0, 255]), none: undefined });
  waiting.get('b')!.reject(new Error('no such chat'));
  assert.deepEqual(await calls[0], { bytes: new Uint8Array([0, 255]) });
  await failed;
  close();
});

it('says that the answer comes later only to a window that can take it', async () => {
  const reply = await post({ [LATE_ANSWER_HEADER]: '1' }, 'late');
  assert.equal(reply.status, 202);
  const { late } = (await reply.json()) as Extract<RpcReply, { late: string }>;
  assert.match(late, /^[0-9a-f-]{36}$/);
  waiting.get('late')!.resolve(null);

  const held = post({}, 'held');
  await new Promise((resolve) => setTimeout(resolve, 700));
  waiting.get('held')!.resolve('answer');
  const answered = await held;
  assert.deepEqual(await answered.json(), { ok: true, result: 'answer' });
});

it('fails what still waits when the connection that brings the answers is lost', async () => {
  const answers = new LateAnswers();
  const response: RpcResponse = { ok: true, result: 1 };
  const before = answers.current;
  answers.receive('early', response);
  assert.equal(await answers.take('early', before), response, 'an answer may overtake the word that it comes later');

  const lost = assert.rejects(answers.take('one', before), /connection to the server was lost/);
  answers.lose();
  await lost;
  await assert.rejects(answers.take('two', before), /connection to the server was lost/);
  const next = answers.take('three', answers.current);
  answers.receive('three', response);
  assert.equal(await next, response);
});
