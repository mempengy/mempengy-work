// An OpenAI-compatible model vendor for tests of the container, reached through the stand-in's gateway. A message `RUN: <command>` makes
// it call the shell tool; `TOOL: <name> <arguments as JSON>` another one; `HOLD` makes it wait until released.
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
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

function textOf(content: unknown): string {
  if (Array.isArray(content)) {
    return content.map((part) => (part as { text?: string }).text ?? '').join('');
  }

  return typeof content === 'string' ? content : '';
}

interface Call {
  name: string;
  arguments: string;
}

/** The call of a tool a message asks for. */
function callFor(asked: string): Call | undefined {
  const command = /RUN: (.*)/.exec(asked)?.[1];
  if (command) {
    return { name: 'bash', arguments: JSON.stringify({ command }) };
  }

  const [, name, input] = /TOOL: (\S+) (\{.*\})/.exec(asked) ?? [];

  return name ? { name, arguments: input } : undefined;
}

/** The answer of `/chat/completions`, streamed or not: a call of the shell tool, or plain words. */
function complete(response: ServerResponse, { isStreamed, words, call, id }: { isStreamed: boolean; words: string; call?: Call; id: number }) {
  const toolCall = call && { index: 0, id: `call-${id}`, type: 'function', function: call };
  const finish = toolCall ? 'tool_calls' : 'stop';
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
  const base = { id: `completion-${id}`, created: 1, model: 'fake-model' };
  if (!isStreamed) {
    const message = { role: 'assistant', content: toolCall ? null : words, ...(toolCall ? { tool_calls: [toolCall] } : {}) };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }], usage }));

    return;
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
}

/** What the last message of the user asks, and the tool to call for it. Only a run has tools: a title or a summary gets plain words. */
function readRequest({ messages, tools }: { messages: Message[]; tools?: unknown[] }) {
  const asked = textOf([...messages].reverse().find((message) => message.role === 'user')?.content);
  const isRun = !!tools?.length;
  const call = isRun && messages.at(-1)!.role === 'user' ? callFor(asked) : undefined;

  return { asked, call, isHeld: isRun && asked.includes('HOLD') };
}

/** With `tls`, it stands where a vendor's real name leads, on port 443 of an address of its own. */
export async function startVendor(tls?: { key: string; certificate: string; address: string }, listen = { port: 0, address: '127.0.0.1' }) {
  const requests: VendorRequest[] = [];
  const held: (() => void)[] = [];
  let isHolding = true;
  const serve = async (request: IncomingMessage, response: ServerResponse) => {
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
    const { asked, call, isHeld } = readRequest(body);
    if (isHeld && isHolding) {
      await new Promise<void>((resolve) => held.push(resolve));
    }

    complete(response, { isStreamed: !!body.stream, words: `answer to: ${asked.slice(0, 80)}`, call, id: requests.length });
  };

  const server = tls ? createSecureServer({ key: readFileSync(tls.key), cert: readFileSync(tls.certificate) }, serve) : createServer(serve);
  await new Promise<void>((resolve) => server.listen(tls ? 443 : listen.port, tls?.address ?? listen.address, resolve));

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
