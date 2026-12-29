// An OpenAI-compatible model vendor for tests of the container, reached through the stand-in's gateway. A message `RUN: <command>` makes
// it call the shell tool; `HOLD` makes it wait until released.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

interface Message {
  role: string;
  content: unknown;
  tool_call_id?: string;
}

export interface VendorRequest {
  path: string;
  authorization: string;
  chat: string;
  messages: Message[];
}

const textOf = (content: unknown) =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((part) => (part as { text?: string }).text ?? '').join('') : '';

export async function startVendor() {
  const requests: VendorRequest[] = [];
  const held: (() => void)[] = [];
  let isHolding = true;
  let calls = 0;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk as Buffer);
    }

    if (request.url?.endsWith('/models')) {
      // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API
      return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'fake-model' }] }));
    }

    const body = JSON.parse(Buffer.concat(chunks).toString()) as { messages: Message[]; stream?: boolean; tools?: unknown[] };
    requests.push({
      path: request.url ?? '',
      authorization: request.headers.authorization ?? '',
      chat: String(request.headers['x-pengy-chat'] ?? ''),
      messages: body.messages
    });
    const last = body.messages.at(-1)!;
    const asked = textOf([...body.messages].reverse().find((message) => message.role === 'user')?.content);
    // Only the run itself has tools: a request for a title or a summary gets plain words at once.
    const command = body.tools?.length && last.role === 'user' ? /RUN: (.*)/.exec(asked)?.[1] : undefined;
    if (body.tools?.length && asked.includes('HOLD') && isHolding) {
      await new Promise<void>((resolve) => held.push(resolve));
    }

    const words = `answer to: ${asked.slice(0, 80)}`;
    const toolCall = command && { index: 0, id: `call-${++calls}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command }) } };
    const finish = toolCall ? 'tool_calls' : 'stop';
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
    const base = { id: `completion-${requests.length}`, created: 1, model: 'fake-model' };
    if (!body.stream) {
      const message = { role: 'assistant', content: toolCall ? null : words, ...(toolCall ? { tool_calls: [toolCall] } : {}) };

      return response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }], usage }));
    }

    const delta = { role: 'assistant', ...(toolCall ? { tool_calls: [toolCall] } : { content: words }) };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const chunk of [
      { ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }] },
      { ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: finish }], usage }
    ]) {
      response.write(`data: ${JSON.stringify(chunk)}\n\n`);
    }

    response.end('data: [DONE]\n\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    held,
    release() {
      isHolding = false;
      held.splice(0).forEach((resolve) => resolve());
    },
    close() {
      this.release();
      server.closeAllConnections();
      server.close();
    }
  };
}
