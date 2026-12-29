// What the gateway records of a call: under the model the request asks for, read as the vendor reads it, and also when the answer is
// cut off or the names do not match.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startVendorPlane, until } from '../support/gateway-vendor';

const JSON_BODY = { 'content-type': 'application/json' };

test('the model is read from the request itself, and a name in the answer or a user’s words change nothing', async () => {
  const received: string[] = [];
  const { open, usageRows } = await startVendorPlane('gateway_usage', (incoming, response) => {
    let body = '';
    incoming.on('data', (chunk) => (body += chunk));
    incoming.on('end', () => {
      received.push(body);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"model":"billed-model","usage":{"prompt_tokens":3,"completion_tokens":1}}');
    });
  });
  const send = async (body: string) => {
    const answer = await open('/v1/chat/completions', { method: 'POST', headers: JSON_BODY, body }).answer;
    answer.resume();
  };

  // The words come first, and `model` twice: the vendor takes the last.
  await send(JSON.stringify({ messages: [{ role: 'user', content: '"model":"from-the-words"' }], model: 'asked-model' }));
  await usageRows(1);
  await send('{"model":"first","messages":[],"model":"last"}');
  await usageRows(2);
  await send('{"messages":[]}');
  const rows = await usageRows(3);
  assert.deepEqual(rows.map((row) => row.model).sort(), ['asked-model', 'billed-model', 'last']);
  assert.ok(rows.every((row) => row.input === 3 && row.reported));
});

test('a streamed completion is asked to say what it used', async () => {
  const received: Record<string, unknown>[] = [];
  const { open, usageRows } = await startVendorPlane('gateway_usage', (incoming, response) => {
    let body = '';
    incoming.on('data', (chunk) => (body += chunk));
    incoming.on('end', () => {
      received.push(JSON.parse(body));
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: {"choices":[]}\n\ndata: [DONE]\n\n');
    });
  });
  const answer = await open('/v1/chat/completions', { method: 'POST', headers: JSON_BODY, body: '{"model":"m","stream":true}' }).answer;
  answer.resume();
  const [row] = await usageRows();
  assert.deepEqual(received[0].stream_options, { include_usage: true });
  // Nothing was reported, and the call is still there.
  assert.deepEqual([row.model, row.reported], ['m', false]);
});

test('a call whose reader goes away is recorded with what had arrived', async () => {
  let isClosed = false;
  const { open, usageRows } = await startVendorPlane('gateway_usage', (_incoming, response) => {
    response.on('close', () => (isClosed = true));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('event: message_start\ndata: {"type":"message_start","message":{"model":"c","usage":{"input_tokens":9,"output_tokens":1}}}\n\n');
  });
  const streaming = open('/v1/messages', { method: 'POST', headers: JSON_BODY, body: '{"model":"c","stream":true}' });
  const answer = await streaming.answer;
  await new Promise((resolve) => answer.once('data', resolve));
  streaming.request.destroy();
  await until(() => isClosed, 'the vendor’s side to close');
  const [row] = await usageRows();
  assert.deepEqual([row.input, row.output, row.reported], [9, 1, true]);
});

test('a compressed request to a model is refused', async () => {
  const { open } = await startVendorPlane('gateway_usage', (_incoming, response) => response.end('{}'));
  const answer = await open('/v1/chat/completions', { method: 'POST', headers: { ...JSON_BODY, 'content-encoding': 'gzip' }, body: 'x' }).answer;
  assert.equal(answer.statusCode, 403);
});
