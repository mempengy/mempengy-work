import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolMessage } from 'langchain';
import { degenerateArgument, isDegenerateText, malformedCalls, shortenError } from '@mempengy/core/agent/malformed-calls';

type Middleware = { wrapToolCall: (request: unknown, handler: (request?: unknown) => Promise<ToolMessage>) => Promise<ToolMessage> };

const call = (args: unknown) => ({ toolCall: { name: 'task', args, id: 'call-1' } });
const okay = async () => new ToolMessage({ content: 'done', tool_call_id: 'call-1' });

test('repeated fragments are degenerate, ordinary long text is not', () => {
  assert.equal(isDegenerateText('The previous text is garbled. '.repeat(500)), true);
  const prose = Array.from({ length: 2000 }, (_, i) => `word${i * 7919 + (i % 13)}`).join(' ');
  assert.equal(isDegenerateText(prose), false);
  assert.equal(isDegenerateText('short '.repeat(10)), false);
});

test('names the nested argument that holds the repeated text', () => {
  assert.equal(degenerateArgument({ description: 'ok', prompt: 'ok' }), undefined);
  assert.equal(degenerateArgument({ items: [{ text: 'a b '.repeat(4000) }] }), 'items[0].text');
});

test('a degenerate call is refused without running', async () => {
  let ran = false;
  const result = await (malformedCalls() as unknown as Middleware).wrapToolCall(call({ description: 'x '.repeat(6000) }), async () => {
    ran = true;

    return okay();
  });
  assert.equal(ran, false);
  assert.equal(result.status, 'error');
  assert.match(String(result.content), /Refused: the "description" argument of task/);
});

test('a normal call passes through', async () => {
  const result = await (malformedCalls() as unknown as Middleware).wrapToolCall(call({ description: 'Research', prompt: 'Do it' }), okay);
  assert.equal(result.content, 'done');
});

test('a thrown error that echoes the arguments is shortened', async () => {
  const echoed = `Error invoking tool 'task' with kwargs ${'x'.repeat(5000)}`;
  const result = await (malformedCalls() as unknown as Middleware).wrapToolCall(call({}), async () => {
    throw new Error(echoed);
  });
  assert.equal(result.status, 'error');
  assert.ok(String(result.content).length < 900);
  assert.equal(shortenError('short'), 'short');
});

test('any other throw reaches the run unchanged', async () => {
  const pause = new Error('interrupt');
  await assert.rejects(
    (malformedCalls() as unknown as Middleware).wrapToolCall(call({}), async () => {
      throw pause;
    }),
    (error) => error === pause
  );
});
