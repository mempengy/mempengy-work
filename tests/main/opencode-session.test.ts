// The OpenCode gateways' session header follows the thread, through the real agent and a gateway that only records requests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpenCodeProvider } from '@mempengy/core/agent/providers/opencode';
import { AgentService } from '@mempengy/core/agent/service';

function createGateway() {
  const sessionIds: string[] = [];
  const respond = async (_input: unknown, init?: RequestInit) => {
    sessionIds.push(new Headers(init?.headers).get('x-opencode-session') ?? '');
    const reply = { id: 'r', created: 0, model: 'glm' };
    if (!JSON.parse(String(init?.body)).stream) {
      return Response.json({
        ...reply,
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }]
      });
    }

    const chunk = { ...reply, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: 'stop' }] };

    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };

  return { sessionIds, fetch: respond as typeof fetch };
}

async function createService(gateway: ReturnType<typeof createGateway>) {
  // One model for every thread, as a cached agent has.
  const model = await new OpenCodeProvider('opencode-go').createChatModel('glm', '', { apiKey: 'key', fetch: gateway.fetch });
  const service = new AgentService({ resolveModel: () => model, tools: () => [] });
  const workspace = mkdtempSync(join(tmpdir(), 'pengy-session-'));
  const send = (threadId: string) => service.send({ threadId, workspace, model: 'x', permission: 'auto' }, 'hi', () => {});

  return { service, send };
}

async function collectSessionIds(gateway: ReturnType<typeof createGateway>, task: () => Promise<unknown>) {
  const start = gateway.sessionIds.length;
  await task();
  const sent = gateway.sessionIds.slice(start);
  assert.ok(sent.length > 0, 'the gateway was called');
  assert.equal(new Set(sent).size, 1);
  assert.match(sent[0], /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);

  return sent[0];
}

test('a thread keeps its session id and another thread gets its own', async () => {
  const gateway = createGateway();
  const { service, send } = await createService(gateway);
  const first = await collectSessionIds(gateway, () => send('A'));
  const other = await collectSessionIds(gateway, () => send('B'));
  assert.notEqual(first, other);
  assert.equal(await collectSessionIds(gateway, () => send('A')), first);
  assert.equal(await collectSessionIds(gateway, () => service.title('A', 'x', 'hi')), first);
});

test('the session id of a thread survives a restart', async () => {
  const gateway = createGateway();
  const before = await createService(gateway);
  const after = await createService(gateway);
  const first = await collectSessionIds(gateway, () => before.send('A'));
  assert.equal(await collectSessionIds(gateway, () => after.send('A')), first);
});
