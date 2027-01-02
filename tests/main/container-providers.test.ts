import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBuiltinProviders, ProviderRegistry } from '@mempengy/core/agent/providers/registry';
import { runInThread } from '@mempengy/core/agent/providers/thread-context';
import { CHAT_HEADER, LENT_KEY_HEADER } from '@mempengy/core/container/protocol';
import { createGatewayFetch, providerTransport } from '@mempengy/core/container/runtime/gateway';
import { createContainerModels } from '@mempengy/core/container/runtime/models';
import { ControlSession } from '@mempengy/core/container/runtime/session';
import { ContainerSettings } from '@mempengy/core/container/runtime/settings';
import { startControl } from '../support/container-control';

interface Vendor {
  /** The provider, the model and the address its requests are meant for. */
  provider: string;
  model: string;
  origin: string;
  path: RegExp;
  /** The chunks of a streamed answer, the first of which carries `hello`. */
  chunks: string[];
  contentType: string;
}

const sse = (event: string | undefined, body: unknown) => `${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(body)}\n\n`;

const openAiChunk = (content: string, finish: string | null) =>
  sse(undefined, { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { content }, finish_reason: finish }] });

const OPENAI_CHUNKS = [openAiChunk('hello', null), openAiChunk('', 'stop'), 'data: [DONE]\n\n'];

const response = (type: string, body: Record<string, unknown>) => sse(type, { type, sequence_number: 0, ...body });
const answered = {
  id: 'r',
  object: 'response',
  created_at: 1,
  model: 'm',
  status: 'completed',
  output: [],
  usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 }
};
/** An answer of the Responses API, which a ChatGPT sign-in speaks. */
const RESPONSES_CHUNKS = [
  response('response.created', { response: { ...answered, status: 'in_progress' } }),
  response('response.output_text.delta', { item_id: 'i', output_index: 0, content_index: 0, delta: 'hello', logprobs: [] }),
  response('response.completed', { response: answered })
];

const VENDORS: Vendor[] = [
  {
    provider: 'custom-fake',
    model: 'm',
    origin: 'https://custom.example.test',
    path: /\/chat\/completions$/,
    chunks: OPENAI_CHUNKS,
    contentType: 'text/event-stream'
  },
  {
    provider: 'openrouter',
    model: 'vendor/m',
    origin: 'https://openrouter.ai',
    path: /\/chat\/completions$/,
    chunks: OPENAI_CHUNKS,
    contentType: 'text/event-stream'
  },
  {
    provider: 'anthropic',
    model: 'claude-test',
    origin: 'https://api.anthropic.com',
    path: /\/v1\/messages/,
    chunks: [
      sse('message_start', {
        type: 'message_start',
        message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-test', content: [], usage: { input_tokens: 1, output_tokens: 1 } }
      }),
      sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
        sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello' } }),
      sse('content_block_stop', { type: 'content_block_stop', index: 0 }) +
        sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }) +
        sse('message_stop', { type: 'message_stop' })
    ],
    contentType: 'text/event-stream'
  },
  {
    provider: 'google',
    model: 'gemini-test',
    origin: 'https://generativelanguage.googleapis.com',
    path: /:streamGenerateContent/,
    chunks: [
      sse(undefined, { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'hello' }] } }] }),
      sse(undefined, { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: '' }] }, finishReason: 'STOP' }] })
    ],
    contentType: 'text/event-stream'
  },
  {
    provider: 'openai',
    model: 'gpt-test',
    origin: 'https://api.openai.com',
    path: /^\/v1\/chat\/completions$/,
    chunks: OPENAI_CHUNKS,
    contentType: 'text/event-stream'
  },
  {
    provider: 'openai-chatgpt',
    model: 'gpt-test',
    origin: 'https://api.openai.com',
    path: /^\/v1\/responses$/,
    chunks: RESPONSES_CHUNKS,
    contentType: 'text/event-stream'
  },
  {
    provider: 'opencode',
    model: 'oc-test',
    origin: 'https://opencode.ai',
    path: /^\/inference\/openai\/v1\/chat\/completions$/,
    chunks: OPENAI_CHUNKS,
    contentType: 'text/event-stream'
  },
  {
    provider: 'ollama',
    model: 'llama',
    origin: 'http://ollama.example.test:11434',
    path: /\/api\/chat$/,
    chunks: [
      `${JSON.stringify({ model: 'llama', created_at: '2026-01-01T00:00:00Z', message: { role: 'assistant', content: 'hello' }, done: false })}\n`,
      `${JSON.stringify({ model: 'llama', created_at: '2026-01-01T00:00:00Z', message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' })}\n`
    ],
    contentType: 'application/x-ndjson'
  }
];

interface Seen {
  url: string;
  headers: IncomingMessage['headers'];
  isClosedEarly: boolean;
}

/** Answers every request with the chunks of `vendor`; while `isHolding` it stops after the first one. */
async function startUpstream(vendor: Vendor) {
  const seen: Seen[] = [];
  const state = { isHolding: false };
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const entry: Seen = { url: request.url ?? '', headers: request.headers, isClosedEarly: false };
    seen.push(entry);
    request.resume();
    request.on('end', () => {
      response.writeHead(200, { 'content-type': vendor.contentType });
      if (state.isHolding) {
        response.on('close', () => (entry.isClosedEarly = true));
        const first = vendor.chunks.findIndex((chunk) => chunk.includes('hello'));
        response.write(vendor.chunks.slice(0, first + 1).join(''));
        // Ollama's client only notices that it was told to stop when more arrives.
        const more = vendor.provider === 'ollama' ? setInterval(() => response.write(vendor.chunks[first]), 50) : undefined;
        response.on('close', () => clearInterval(more));
      } else {
        response.end(vendor.chunks.join(''));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    seen,
    state,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    }
  };
}

for (const vendor of VENDORS) {
  test(`${vendor.provider} streams through the gateway and can be cancelled, without the key`, { timeout: 60_000 }, async (context) => {
    const control = await startControl();
    const upstream = await startUpstream(vendor);
    const dir = mkdtempSync(join(tmpdir(), 'settings-'));
    context.after(async () => {
      upstream.close();
      await control.close();
      rmSync(dir, { recursive: true, force: true });
    });
    control.upstreams.set(vendor.origin, { target: upstream.url, headers: { 'x-added-by-gateway': 'the-real-key' } });
    const session = await ControlSession.join(control.url, control.startContainer('ada'), 'test');
    const providers = [...createBuiltinProviders()];
    const settings = ContainerSettings.open(
      dir,
      {
        settings: {
          ollamaUrl: 'http://ollama.example.test:11434',
          customProviders: [{ id: 'custom-fake', name: 'Fake', baseUrl: 'https://custom.example.test/v1' }],
          models: [{ provider: vendor.provider, id: vendor.model }],
          activeModel: `${vendor.provider}:${vendor.model}`
        },
        providers: [{ id: vendor.provider, isConnected: true, origins: [vendor.origin] }],
        connectors: [],
        archives: [],
        gitHosts: [],
        gitServers: [],
        gitAccounts: [],
        addedBuiltins: [],
        documents: {}
      },
      () => providers
    );
    const registry = new ProviderRegistry(settings, { providers, transport: providerTransport(session) });
    context.after(() => registry.dispose());
    const model = await runInThread('chat-7', () => registry.resolveModel(`${vendor.provider}:${vendor.model}`));

    let answer = '';
    await runInThread('chat-7', async () => {
      for await (const chunk of await model.stream('hi')) {
        answer += (chunk as { text: string }).text;
      }
    });
    assert.equal(answer, 'hello');
    const request = upstream.seen.at(-1)!;
    assert.match(request.url.split('?')[0], vendor.path);
    assert.equal(request.headers['x-added-by-gateway'], 'the-real-key');
    const through = control.log.gateway.at(-1)!;
    assert.equal(through.kind, 'provider');
    assert.equal(through.id, vendor.provider);
    assert.ok(through.url.startsWith(vendor.origin), through.url);
    assert.equal(through.headers.authorization, `Bearer ${session.credential}`, 'the container shows its own credential only');

    upstream.state.isHolding = true;
    const controller = new AbortController();
    await assert.rejects(
      runInThread('chat-7', async () => {
        for await (const chunk of await model.stream('again', { signal: controller.signal })) {
          if ((chunk as { text: string }).text) {
            controller.abort();
          }
        }
      })
    );
    await control.until(() => upstream.seen.at(-1)!.isClosedEarly, 'the vendor to see the request closed');
  });
}

for (const source of ['openai', 'google', 'anthropic']) {
  test(`a lent ${source} model sends the encrypted key of the chat that asks, though the model is shared`, async (context) => {
    const vendor = VENDORS.find((each) => each.provider === source)!;
    const control = await startControl();
    const upstream = await startUpstream(vendor);
    context.after(async () => {
      upstream.close();
      await control.close();
    });
    control.upstreams.set(vendor.origin, { target: upstream.url, headers: {} });
    const session = await ControlSession.join(control.url, control.startContainer('ada'), 'test');
    const id = `desktop-${source}`;
    const lend = { model: `${id}:${vendor.model}`, providerId: source };
    session.lends.grant('chat-1', { ...lend, token: 'sealed-1' });
    session.lends.grant('chat-2', { ...lend, token: 'sealed-2' });
    const provider = createContainerModels([]).find((each) => each.meta.id === id)!;
    const model = await provider.createChatModel(vendor.model, '', { fetch, ...providerTransport(session)(id) });
    const sentIn = async (chatId: string) => {
      await runInThread(chatId, async () => {
        for await (const chunk of await model.stream('hi')) {
          assert.ok(chunk);
        }
      });
      const { headers } = control.log.gateway.at(-1)!;

      return [headers[CHAT_HEADER], headers[LENT_KEY_HEADER]];
    };

    assert.deepEqual(await sentIn('chat-1'), ['chat-1', 'sealed-1']);
    assert.deepEqual(await sentIn('chat-2'), ['chat-2', 'sealed-2']);
    session.lends.release('chat-1');
    assert.deepEqual(await sentIn('chat-1'), ['chat-1', undefined]);

    const own = createGatewayFetch(session, 'provider', source);
    await runInThread('chat-2', () => own(`${vendor.origin}/v1/models`));
    assert.equal(control.log.gateway.at(-1)!.headers[LENT_KEY_HEADER], undefined, 'only to the lent provider');
  });
}
