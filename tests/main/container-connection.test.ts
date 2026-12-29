import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ControlConnection, type ConnectionHandlers } from '@mempengy/core/container/runtime/connection';
import { createClients } from '@mempengy/core/container/runtime/data';
import { ControlSession, Refused } from '@mempengy/core/container/runtime/session';
import { startControl, type Control } from '../support/container-control';

async function setUp(context: { after(hook: () => unknown): void }) {
  const control = await startControl();
  context.after(() => control.close());
  const session = await ControlSession.join(control.url, control.startContainer('ada'), 'test');

  return { control, session, clients: createClients(session) };
}

const newChat = {
  title: 'Kept once',
  titleSource: 'user',
  workspace: null,
  model: '',
  projectId: null,
  parentId: null,
  workspaceId: null,
  mode: 'work',
  permission: null,
  sandbox: null
} as const;

function connect(control: Control, session: ControlSession, context: { after(hook: () => unknown): void }, handlers: Partial<ConnectionHandlers>) {
  const connection = new ControlConnection(session, '/workspace', {
    call: async () => undefined,
    notice: () => undefined,
    stop: () => undefined,
    welcomed: async () => undefined,
    ...handlers
  });
  context.after(() => connection.close());
  connection.open();

  return connection;
}

test('a join token works once, and a refusal says why', async (context) => {
  const { control } = await setUp(context);
  const token = control.startContainer('ada');
  await ControlSession.join(control.url, token, 'test');
  await assert.rejects(ControlSession.join(control.url, token, 'test'), (error) => error instanceof Refused && error.code === 'bad_token');
});

test('a write whose answer is lost is repeated and done once', async (context) => {
  const { control, clients } = await setUp(context);
  control.loseAnswers('threads.create', 2);
  const chat = await clients.core.threads.create({ ...newChat });
  const listed = await control.dataOf('ada').threads.directory();
  assert.deepEqual(
    listed.map(({ id }) => id),
    [chat.id]
  );
});

test('a server that is busy is asked again; one that refuses is not', async (context) => {
  const { control, clients } = await setUp(context);
  control.refuse('unavailable', 2);
  assert.deepEqual(await clients.core.threads.directory(), []);
  control.refuse('not_allowed', 1);
  await assert.rejects(clients.core.threads.directory(), (error) => error instanceof Refused && error.code === 'not_allowed');
  control.refuse('over_limit', 1);
  await assert.rejects(clients.core.threads.directory(), (error) => error instanceof Refused && error.code === 'over_limit');
});

test('a newer container ends this one’s requests at once', async (context) => {
  const { control, session, clients } = await setUp(context);
  let replaced = 0;
  session.onReplaced(() => replaced++);
  control.raiseEpoch('ada');
  await assert.rejects(clients.core.threads.directory(), (error) => error instanceof Refused && error.code === 'replaced');
  await assert.rejects(clients.core.threads.create({ ...newChat }), /newer container/);
  assert.equal(replaced, 1);
});

test('what only a window may do is refused to a container', async (context) => {
  const { clients } = await setUp(context);
  const chat = await clients.core.threads.create({ ...newChat });
  await assert.rejects(clients.core.threads.setPermission(chat.id, 'auto'));
});

test('a call is done once however often it is sent, can be cancelled, and unconfirmed events are sent again', async (context) => {
  const { control, session } = await setUp(context);
  let done = 0;
  let isCancelled = false;
  const connection = connect(control, session, context, {
    call: async (channel, senderId, args, { signal }) => {
      done++;
      if (channel === 'slow') {
        await new Promise((resolve) => signal.addEventListener('abort', resolve));
        isCancelled = true;
      }

      return { channel, senderId, args };
    }
  });
  await control.ready('ada');
  const call = () => control.call('ada', 'echo', [1, new Uint8Array([2])], { id: 'call-1', senderId: 'window-9' });
  assert.deepEqual(await call(), { channel: 'echo', senderId: 'window-9', args: [1, new Uint8Array([2])] });
  assert.deepEqual(await call(), { channel: 'echo', senderId: 'window-9', args: [1, new Uint8Array([2])] });
  assert.equal(done, 1);

  const slow = control.call('ada', 'slow', [], { id: 'call-2' });
  await control.until(() => done === 2, 'the slow call to start');
  control.cancel('ada', 'call-2');
  await slow;
  assert.ok(isCancelled);

  control.setAcking(false);
  connection.sendEvent(null, 'library:changed', { n: 1 });
  const events = () => control.log.frames.filter((frame) => frame.type === 'event');
  await control.until(() => events().length === 1, 'the event');
  control.dropConnections();
  control.setAcking(true);
  await control.until(() => events().length === 2, 'the event again');
  assert.deepEqual(new Set(events().map((frame) => frame.type === 'event' && frame.sequence)), new Set([1]));
  await connection.flush(2000);
});
