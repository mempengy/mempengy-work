/**
 * A scripted model server that speaks the OpenAI chat-completions protocol. The app under test connects to it as a custom
 * provider, so everything between the composer and the wire is the real code. Rules match on what a request holds, not on
 * the order requests arrive in, because several agents (a huddle) call the model at the same time.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const STUB_MODEL = 'stub-model';

interface StubMessage {
  role: string;
  content: string | { type: string; text?: string }[] | null;
}

interface StubBody {
  model: string;
  stream?: boolean;
  messages: StubMessage[];
  tools?: { function: { name: string } }[];
}

/** One call the app made to the model, flattened to what a rule or an assertion wants to read. */
export interface ModelRequest {
  /** The system prompt, then every message after it, as text. */
  system: string;
  transcript: string;
  lastRole: string;
  lastText: string;
  toolNames: string[];
}

export interface Reply {
  text?: string;
  toolCalls?: { name: string; args: Record<string, unknown> }[];
  /** Answers with this HTTP status instead. */
  status?: number;
  /** The reply is not finished until this settles: its text is streamed first, so a run can be looked at midway. */
  hold?: Promise<void>;
}

export interface Rule {
  name: string;
  match: (request: ModelRequest) => boolean;
  reply: Reply | ((request: ModelRequest) => Reply);
  /** How many requests the rule answers. Unlimited when left out. */
  times?: number;
}

/** Matches the request that a message the user typed starts. */
export const userSays = (text: string) => (request: ModelRequest) => request.lastRole === 'user' && request.lastText === text;

/** Matches the request that follows a tool call, by what the tool returned. */
export const toolReturned = (text: string) => (request: ModelRequest) => request.lastRole === 'tool' && request.lastText.includes(text);

function textOf(content: StubMessage['content']): string {
  if (typeof content === 'string') {
    return content;
  }

  return (content ?? []).map((part) => part.text ?? '').join('\n');
}

function describeRequest(body: StubBody): ModelRequest {
  const system = body.messages.filter((message) => message.role === 'system' || message.role === 'developer');
  const rest = body.messages.filter((message) => !system.includes(message));
  const last = rest.at(-1);

  return {
    system: system.map((message) => textOf(message.content)).join('\n'),
    transcript: rest.map((message) => `${message.role}: ${textOf(message.content)}`).join('\n'),
    lastRole: last?.role ?? '',
    lastText: textOf(last?.content ?? ''),
    toolNames: (body.tools ?? []).map((tool) => tool.function.name)
  };
}

async function readJson(incoming: IncomingMessage): Promise<StubBody> {
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) {
    chunks.push(chunk as Buffer);
  }

  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as StubBody;
}

function sendJson(outgoing: ServerResponse, status: number, body: unknown) {
  outgoing.writeHead(status, { 'content-type': 'application/json' });
  outgoing.end(JSON.stringify(body));
}

function toolCallsOf(reply: Reply, firstCallNumber: number) {
  return (reply.toolCalls ?? []).map((call, index) => ({
    index,
    id: `call_stub_${firstCallNumber + index}`,
    type: 'function' as const,
    function: { name: call.name, arguments: JSON.stringify(call.args) }
  }));
}

const USAGE = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };

export class ModelStub {
  /** Every chat request, in the order it arrived, with the rule that answered it. */
  readonly requests: (ModelRequest & { rule: string | null })[] = [];
  private rules: (Rule & { used: number })[] = [];
  private callCount = 0;
  private readonly server = createServer((incoming, outgoing) => {
    this.handle(incoming, outgoing).catch((e: unknown) => sendJson(outgoing, 500, { error: { message: String(e) } }));
  });

  url = '';

  async start() {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`;
  }

  async stop() {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  /** Adds a rule. The first rule that matches a request answers it, so add the specific ones first. */
  on(rule: Rule) {
    this.rules.push({ ...rule, used: 0 });
  }

  /** The requests no rule answered. A test that leaves any here has a script that does not fit the app. */
  unmatched() {
    return this.requests.filter((request) => request.rule === null);
  }

  private async handle(incoming: IncomingMessage, outgoing: ServerResponse) {
    if (incoming.url === '/v1/models') {
      const models = [{ id: STUB_MODEL }];
      // `data` is the field name in the OpenAI protocol.
      // oxlint-disable-next-line id-denylist
      sendJson(outgoing, 200, { data: models });

      return;
    }

    if (incoming.url !== '/v1/chat/completions') {
      sendJson(outgoing, 404, { error: { message: `The stub has no route ${incoming.url}` } });

      return;
    }

    const body = await readJson(incoming);
    const request = describeRequest(body);
    const rule = this.rules.find((candidate) => candidate.used < (candidate.times ?? Infinity) && candidate.match(request));
    this.requests.push({ ...request, rule: rule?.name ?? null });
    if (!rule) {
      // 400 is not retried by the client, so the failure shows at once.
      sendJson(outgoing, 400, { error: { message: `No stub rule matches: ${request.lastText.slice(0, 200)}` } });

      return;
    }

    rule.used += 1;
    const reply = typeof rule.reply === 'function' ? rule.reply(request) : rule.reply;
    if (reply.status) {
      sendJson(outgoing, reply.status, { error: { message: 'Scripted failure' } });

      return;
    }

    await this.answer(outgoing, body, reply);
  }

  private async answer(outgoing: ServerResponse, body: StubBody, reply: Reply) {
    const toolCalls = toolCallsOf(reply, this.callCount);
    this.callCount += toolCalls.length;
    const finishReason = toolCalls.length ? 'tool_calls' : 'stop';
    const envelope = { id: 'chatcmpl-stub', created: 0, model: body.model };
    const message = { role: 'assistant', content: reply.text ?? '', ...(toolCalls.length ? { tool_calls: toolCalls } : {}) };
    if (!body.stream) {
      await reply.hold;
      sendJson(outgoing, 200, { ...envelope, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finishReason }], usage: USAGE });

      return;
    }

    const chunk = (extra: object) => outgoing.write(`data: ${JSON.stringify({ ...envelope, object: 'chat.completion.chunk', ...extra })}\n\n`);
    outgoing.writeHead(200, { 'content-type': 'text/event-stream' });
    chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
    for (const word of (reply.text ?? '').match(/\S+\s*/g) ?? []) {
      chunk({ choices: [{ index: 0, delta: { content: word }, finish_reason: null }] });
    }

    await reply.hold;
    // The app may have stopped the run while the reply was held.
    if (outgoing.destroyed) {
      return;
    }

    if (toolCalls.length) {
      chunk({ choices: [{ index: 0, delta: { tool_calls: toolCalls }, finish_reason: null }] });
    }

    chunk({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }] });
    chunk({ choices: [], usage: USAGE });
    outgoing.end('data: [DONE]\n\n');
  }
}
