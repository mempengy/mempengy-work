// Characterization of AgentService.run(): a scripted model drives the real agent, and what comes out is the stream of events the interface depends on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { tool } from 'langchain';
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { InMemoryCheckpointer } from '@mempengy/core/agent/checkpoints/checkpointer';
import { AgentService } from '@mempengy/core/agent/service';
import { NetworkApprovals } from '@mempengy/core/agent/network-approvals';
import { editTools } from '@mempengy/core/agent/tools/edit-tools';
import { askTools } from '@mempengy/core/agent/tools/ask-tools';
import { planTools } from '@mempengy/core/agent/plan-mode';
import { toolGroupTools } from '@mempengy/core/agent/tool-groups';
import { noteFile } from '@mempengy/core/agent/file-stamps';
import { verificationFor } from '@mempengy/core/agent/verification/verification';
import type { AgentEvent, PermissionMode } from '@mempengy/shared/events';
import type { ChatResult } from '@langchain/core/outputs';
import type { BaseMessage } from '@langchain/core/messages';
import type { StructuredToolInterface } from '@langchain/core/tools';

/** An event from a subagent, with the fields these tests read from any kind of it. */
type NestedEvent = AgentEvent & { ns: string[]; task?: string; text?: string; call?: { args?: { query?: string } } };

type EventOf<Type extends AgentEvent['type']> = Extract<AgentEvent, { type: Type }>;

type Chunk = ConstructorParameters<typeof AIMessageChunk>[0];

/** One model call = a list of chunks, streamed in order. Calls beyond the script repeat its last step. */
class Scripted extends BaseChatModel {
  calls = 0;
  constructor(private steps: Chunk[][] | ((messages: BaseMessage[], call: number) => Chunk[])) {
    super({});
  }

  _llmType() {
    return 'scripted';
  }

  bindTools() {
    return this;
  }

  private next(messages: BaseMessage[]): Chunk[] {
    const callIndex = this.calls++;

    return typeof this.steps === 'function' ? this.steps(messages, callIndex) : this.steps[Math.min(callIndex, this.steps.length - 1)];
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    const chunks = this.next(messages);

    return {
      generations: [
        {
          message: new AIMessageChunk({ content: chunks.map((chunk) => new AIMessageChunk(chunk).text).join('') }),
          text: ''
        }
      ]
    };
  }

  async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    for (const chunk of this.next(messages)) {
      const message = new AIMessageChunk(chunk);
      yield new ChatGenerationChunk({ text: typeof message.content === 'string' ? message.content : '', message });
    }
  }
}

const call = (id: string, name: string, args: object): Chunk => ({ content: '', tool_call_chunks: [{ id, name, args: JSON.stringify(args), index: 0 }] });
const text = (content: string): Chunk => ({ content });

function harness(model: Scripted, tools: StructuredToolInterface[] = [], mode: PermissionMode = 'auto', networkApprovals = new NetworkApprovals()) {
  const workspace = mkdtempSync(join(tmpdir(), 'pengy-run-'));
  const checkpointer = new InMemoryCheckpointer();
  const svc = new AgentService({ resolveModel: () => model, tools: () => tools, networkApprovals, checkpointer });
  const opts = { threadId: 'T', workspace, model: 'x', permission: mode };
  const events: AgentEvent[] = [];
  const emit = (e: AgentEvent) => events.push(e);

  return { svc, checkpointer, opts, events, emit, workspace };
}

const types = (evs: AgentEvent[]) => evs.filter((e) => e.type !== 'model_status').map((e) => e.type);
const echo = tool(async ({ word }: { word: string }) => `echo:${word}`, { name: 'echo', description: 'echo', schema: z.object({ word: z.string() }) });

test('a plain answer streams as tokens between run_start and run_end, with the context usage', async () => {
  const chat = harness(new Scripted([[text('Hello '), { content: 'world', usage_metadata: { input_tokens: 42, output_tokens: 2, total_tokens: 44 } }]]));
  await chat.svc.send(chat.opts, 'hi', chat.emit);
  assert.equal(chat.events[0].type, 'run_start');
  assert.deepEqual(chat.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
  assert.equal(
    chat.events
      .filter((e) => e.type === 'token')
      .map((e) => (e as EventOf<'token'>).text)
      .join(''),
    'Hello world'
  );
  const usage = chat.events.find((e) => e.type === 'usage') as EventOf<'usage'>;
  assert.equal(usage.input, 42);
  assert.ok(usage.limit > 0);
});

test("the model's reasoning arrives as thought events, apart from the answer", async () => {
  const chat = harness(
    new Scripted([
      [
        { content: '', additional_kwargs: { reasoning_content: 'Let me think. ' } },
        { content: '', additional_kwargs: { reasoning_content: 'Done.' } },
        text('Answer')
      ]
    ])
  );
  await chat.svc.send(chat.opts, 'hi', chat.emit);
  assert.equal(
    chat.events
      .filter((e) => e.type === 'thought')
      .map((e) => (e as EventOf<'thought'>).text)
      .join(''),
    'Let me think. Done.'
  );
  assert.equal(
    chat.events
      .filter((e) => e.type === 'token')
      .map((e) => (e as EventOf<'token'>).text)
      .join(''),
    'Answer'
  );
});

test('a tool call is announced once, finished with its output, and the model carries on', async () => {
  const chat = harness(new Scripted([[call('c1', 'echo', { word: 'hi' })], [text('It said hi.')]]), [echo]);
  await chat.svc.send(chat.opts, 'go', chat.emit);
  const start = chat.events.filter((e) => e.type === 'tool_start') as EventOf<'tool_start'>[];
  const end = chat.events.filter((e) => e.type === 'tool_end') as EventOf<'tool_end'>[];
  assert.equal(start.length, 1);
  assert.deepEqual(start[0].call, { id: 'c1', name: 'echo', args: { word: 'hi' } });
  assert.equal(end.length, 1);
  assert.equal(end[0].output, 'echo:hi');
  assert.equal(end[0].id, 'c1');
  assert.ok(!end[0].error);
  assert.ok(chat.events.indexOf(start[0]) < chat.events.indexOf(end[0]));
  assert.deepEqual(
    types(chat.events).filter((type) => type === 'run_start' || type === 'run_end'),
    ['run_start', 'run_end']
  );
});

test('a tool that throws fails the run with its message (tools report expected problems in their result instead)', async () => {
  const boom = tool(
    async () => {
      throw new Error('nope');
    },
    { name: 'boom', description: 'fails', schema: z.object({}) }
  );
  const chat = harness(new Scripted([[call('c1', 'boom', {})], [text('ok')]]), [boom]);
  await chat.svc.send(chat.opts, 'go', chat.emit);
  assert.deepEqual(
    types(chat.events).filter((type) => type !== 'tool_draft'),
    ['run_start', 'tool_start', 'error']
  );
  assert.equal((chat.events.at(-1) as EventOf<'error'>).message, 'nope');
});

test('a file change waits for approval; approving runs it and the run finishes', async () => {
  const chat = harness(new Scripted([[call('w1', 'write_file', { file_path: '/note.txt', content: 'hello' })], [text('Written.')]]), [], 'ask');
  await chat.svc.send(chat.opts, 'write it', chat.emit);
  const ask = chat.events.find((e) => e.type === 'interrupt') as EventOf<'interrupt'>;
  assert.equal(ask.requests.length, 1);
  assert.equal(ask.requests[0].call.name, 'write_file');
  assert.deepEqual(ask.requests[0].allowed, ['approve', 'edit', 'reject']);
  assert.deepEqual(chat.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'interrupted' });
  assert.ok(!existsSync(join(chat.workspace, 'note.txt')), 'nothing is written before the decision');

  const after: AgentEvent[] = [];
  await chat.svc.resume(chat.opts, [{ type: 'approve' }], (e) => after.push(e));
  assert.equal(readFileSync(join(chat.workspace, 'note.txt'), 'utf8'), 'hello');
  assert.deepEqual(after.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
  assert.ok(after.some((e) => e.type === 'tool_end'));
  assert.equal(after.filter((e) => e.type === 'tool_start').length, 0, 'the call is not announced a second time after the resume');
});

test('rejecting a file change leaves the disk alone and the model is told', async () => {
  const chat = harness(new Scripted([[call('w1', 'write_file', { file_path: '/note.txt', content: 'hello' })], [text('Understood.')]]), [], 'ask');
  await chat.svc.send(chat.opts, 'write it', chat.emit);
  const after: AgentEvent[] = [];
  await chat.svc.resume(chat.opts, [{ type: 'reject', message: 'No thanks.' }], (e) => after.push(e));
  assert.ok(!existsSync(join(chat.workspace, 'note.txt')));
  assert.ok(after.some((e) => e.type === 'token' && e.text.includes('Understood')));
  assert.deepEqual(after.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
});

test('ask_user pauses the run with the questions, and the answers resume it', async () => {
  const questions = [{ header: 'Tone', question: 'Which tone?', multiSelect: false, options: [{ label: 'Warm' }, { label: 'Formal' }] }];
  const chat = harness(new Scripted([[call('q1', 'ask_user', { questions })], [text('Warm it is.')]]), askTools());
  await chat.svc.send(chat.opts, 'write', chat.emit);
  const ask = chat.events.find((e) => e.type === 'ask') as EventOf<'ask'>;
  assert.equal(ask.callId, 'q1');
  assert.equal(ask.questions[0].question, 'Which tone?');
  assert.deepEqual(chat.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'interrupted' });
  assert.ok(!chat.events.some((e) => e.type === 'interrupt'), 'a question is not an approval');

  const after: AgentEvent[] = [];
  await chat.svc.answer(chat.opts, [{ question: 'Which tone?', selected: ['Warm'] }], (e) => after.push(e));
  const end = after.find((e) => e.type === 'tool_end') as EventOf<'tool_end'>;
  assert.match(end.output, /Which tone\? → Warm/);
  assert.deepEqual(after.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
});

test('keeping planning lets the agent reply, without the card coming back until the user writes', async () => {
  const deps = { isPlanning: () => true, setPlanning: () => assert.fail('must stay in plan mode') };
  const exit = (id: string) => call(id, 'exit_plan', { summary: 'Change the thing.' });
  const script = new Scripted([[exit('p1')], [exit('p2')], [text('What would you like to change?')], [exit('p3')]]);
  const chat = harness(script);
  chat.svc = new AgentService({ resolveModel: () => script, tools: () => planTools(deps), isPlanning: deps.isPlanning });
  const options = { ...chat.opts, mode: 'code' as const };
  await chat.svc.send(options, 'plan it', chat.emit);

  const after: AgentEvent[] = [];
  await chat.svc.answer(options, [{ question: 'Change the thing.', selected: ['Keep planning'] }], (e) => after.push(e));
  assert.ok(!after.some((e) => e.type === 'ask'), 'the card does not come back');
  assert.deepEqual(after.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });

  const later: AgentEvent[] = [];
  await chat.svc.send(options, 'use a guard too', (e) => later.push(e));
  assert.ok(later.some((e) => e.type === 'ask' && e.callId === 'p3'));
});

test('what a tool shows in the chat is sent to the chat, once, and not when the call failed', async () => {
  const view = (fails: boolean) =>
    tool(async () => (fails ? ['Error: no', undefined] : ['shown', { chatView: { feature: 'a2ui', payload: '{"root":"r"}' } }]), {
      name: 'demo_show',
      description: 'show',
      schema: z.object({}),
      responseFormat: 'content_and_artifact'
    });
  const worked = harness(new Scripted([[call('v1', 'demo_show', {})], [text('Here.')]]), [view(false)]);
  await worked.svc.send(worked.opts, 'show', worked.emit);
  const shown = worked.events.filter((e) => e.type === 'chat_view') as EventOf<'chat_view'>[];
  assert.deepEqual(
    shown.map(({ feature, payload }) => ({ feature, payload })),
    [{ feature: 'a2ui', payload: '{"root":"r"}' }]
  );

  const failed = harness(new Scripted([[call('v2', 'demo_show', {})], [text('Sorry.')]]), [view(true)]);
  await failed.svc.send(failed.opts, 'show', failed.emit);
  assert.equal(failed.events.filter((e) => e.type === 'chat_view').length, 0);
});

test('a section being written is shown as it grows, before its tool call completes', async () => {
  const section = tool(async () => 'saved', {
    name: 'artifact_section',
    description: 's',
    schema: z.object({ artifact_id: z.number(), heading: z.string(), markdown: z.string() })
  });
  const pieces = ['{"artifact_id": 7, "heading": "Intro", "markdown": "First ', 'words', ' and more"}'];
  const chunks: Chunk[] = pieces.map((piece, i) => ({
    content: '',
    tool_call_chunks: [{ ...(i === 0 ? { id: 's1', name: 'artifact_section' } : {}), args: piece, index: 0 }]
  }));
  const chat = harness(new Scripted([chunks, [text('Done.')]]), [section]);
  await chat.svc.send(chat.opts, 'write', chat.emit);
  const drafts = chat.events.filter((e) => e.type === 'artifact_draft') as EventOf<'artifact_draft'>[];
  assert.ok(drafts.length >= 1);
  assert.equal(drafts[0].artifactId, 7);
  assert.equal(drafts[0].heading, 'Intro');
  assert.ok(drafts[0].markdown.startsWith('First'));
  assert.ok(chat.events.findIndex((e) => e.type === 'artifact_draft') < chat.events.findIndex((e) => e.type === 'tool_end'));
});

test('any tool call being written is reported by name and size before it completes', async () => {
  const edit = tool(async () => 'ok', { name: 'artifact_edit', description: 'e', schema: z.object({ artifact_id: z.number(), text: z.string() }) });
  const pieces = ['{"artifact_id": 9, "text": "', 'x'.repeat(50), '"}'];
  const chunks: Chunk[] = pieces.map((piece, i) => ({
    content: '',
    tool_call_chunks: [{ ...(i === 0 ? { id: 'e1', name: 'artifact_edit' } : {}), args: piece, index: 0 }]
  }));
  const chat = harness(new Scripted([chunks, [text('Done.')]]), [edit]);
  await chat.svc.send(chat.opts, 'edit', chat.emit);
  const drafts = chat.events.filter((e) => e.type === 'tool_draft') as EventOf<'tool_draft'>[];
  assert.ok(drafts.length >= 1);
  assert.equal(drafts[0].name, 'artifact_edit');
  assert.equal(drafts[0].chars, 0);
  assert.ok(chat.events.findIndex((e) => e.type === 'tool_draft') < chat.events.findIndex((e) => e.type === 'tool_start'));
});

test('a thought ends once when the model starts to write a call, and the draft says what the call is about', async () => {
  const hatch = tool(async () => 'ok', { name: 'huddle_hatch', description: 'h', schema: z.object({ name: z.string(), prompt: z.string() }) });
  const pieces = ['{"name": "Security Reviewer", ', '"prompt": "You are', ' the reviewer"}'];
  const chunks: Chunk[] = [
    { content: '', additional_kwargs: { reasoning_content: 'Hm.' } },
    ...pieces.map((piece, i) => ({
      content: '',
      tool_call_chunks: [{ ...(i === 0 ? { id: 'h1', name: 'huddle_hatch' } : {}), args: piece, index: 0 }]
    }))
  ];
  const chat = harness(new Scripted([chunks, [text('Done.')]]), [hatch]);
  await chat.svc.send(chat.opts, 'hatch', chat.emit);
  const order = types(chat.events).filter((type) => ['thought', 'thought_end', 'tool_draft', 'tool_start'].includes(type));
  assert.deepEqual([...new Set(order)], ['thought', 'thought_end', 'tool_draft', 'tool_start']);
  assert.equal(order.filter((type) => type === 'thought_end').length, 1);
});

test('each call of one message is drafted under its own place, and a short one still says what it is about', async () => {
  const hatch = tool(async () => 'ok', { name: 'huddle_hatch', description: 'h', schema: z.object({ name: z.string() }) });
  const chunks: Chunk[] = ['Counsel', 'Analyst'].flatMap((name, index) => [
    { content: '', tool_call_chunks: [{ id: `h${index}`, name: 'huddle_hatch', args: '', index }] },
    { content: '', tool_call_chunks: [{ args: JSON.stringify({ name }), index }] }
  ]);
  const chat = harness(new Scripted([chunks, [text('Done.')]]), [hatch]);
  await chat.svc.send(chat.opts, 'hatch', chat.emit);
  const drafts = chat.events.filter((e) => e.type === 'tool_draft') as EventOf<'tool_draft'>[];
  assert.deepEqual(
    drafts.map((draft) => [draft.index, draft.subject?.name]),
    [
      [0, undefined],
      [0, 'Counsel'],
      [1, undefined]
    ]
  );
});

test('a model that fails ends the run with its message', async () => {
  const bad = new Scripted([[]]);
  bad._streamResponseChunks = async function* () {
    throw new Error('model exploded');
  } as typeof bad._streamResponseChunks;
  const chat = harness(bad);
  await chat.svc.send(chat.opts, 'hi', chat.emit);
  assert.deepEqual(chat.events.at(-1), { type: 'error', message: 'model exploded' });
  assert.ok(!chat.events.some((e) => e.type === 'run_end'));
});

test('stopping a run ends it as stopped, not as an error', async () => {
  const chat = harness(new Scripted([[text('a')]]), [echo]);
  const slow = tool(
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));

      return 'late';
    },
    { name: 'slow', description: 'slow', schema: z.object({}) }
  );
  const h2 = harness(new Scripted([[call('s1', 'slow', {})], [text('x')]]), [slow]);
  const run = h2.svc.send(h2.opts, 'go', h2.emit);
  await new Promise((resolve) => setTimeout(resolve, 100));
  h2.svc.stop('T');
  await run;
  assert.deepEqual(h2.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'stopped' });
  void chat;
});

test('two delegations at once keep their events apart and tied to the call that started them', async () => {
  const research = tool(async ({ query }: { query: string }) => `results for ${query}`, {
    name: 'web_search',
    description: 'search',
    schema: z.object({ query: z.string() })
  });
  let first = true;
  const model = new Scripted((messages) => {
    const sys = messages
      .filter((message) => message._getType?.() === 'system')
      .map((message) => String(typeof message.content === 'string' ? message.content : JSON.stringify(message.content)))
      .join('\n');
    if (sys.includes('research assistant')) {
      const human = messages
        .filter((message) => message._getType?.() === 'human')
        .map((message) => message.content)
        .join('|');
      if (messages[messages.length - 1]._getType?.() === 'tool') {
        return [text(`REPORT for ${human}`)];
      }

      return [
        {
          content: `looking into ${human}`,
          tool_call_chunks: [{ id: `web-${human.slice(-1)}`, name: 'web_search', args: JSON.stringify({ query: human }), index: 0 }]
        }
      ];
    }

    if (first) {
      first = false;

      return [
        {
          content: 'go',
          tool_call_chunks: ['A', 'B'].map((suffix, i) => ({
            id: `call${suffix}`,
            name: 'task',
            args: JSON.stringify({ description: `Topic ${suffix}`, subagent_type: 'researcher' }),
            index: i
          }))
        }
      ];
    }

    return [text('all done')];
  });
  const chat = harness(model, [research]);
  await chat.svc.send(chat.opts, 'go', chat.emit);
  const sub = chat.events.filter((e) => 'ns' in e && e.ns?.length) as NestedEvent[];
  assert.ok(sub.length > 0);
  assert.ok(sub.every((e) => e.task === 'callA' || e.task === 'callB'));
  const taskEvents = sub
    .filter((e) => e.task === 'callA')
    .map((e) => (e.text ?? '') + (e.call?.args?.query ?? ''))
    .join('|');
  assert.ok(taskEvents.includes('Topic A') && !taskEvents.includes('Topic B'));
  const top = chat.events.filter((e) => e.type === 'tool_start' && !e.ns?.length).map((e) => (e as EventOf<'tool_start'>).call.name);
  assert.deepEqual(top, ['task', 'task']);
  assert.deepEqual(chat.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
});

test('a message sent mid-run reaches the model after the tool results, and rewinding to it keeps them', async () => {
  const seen: string[][] = [];
  const chat = harness(
    new Scripted((messages, callIndex) => {
      seen.push(
        messages
          .filter((message) => message.getType() !== 'system')
          .map(
            (message) =>
              `${message.getType()}:${typeof message.content === 'string' ? message.content : message.content.map((block) => ('text' in block ? block.text : undefined)).join('')}`
          )
      );

      return callIndex === 0 ? [call('c1', 'echo', { word: 'hi' })] : [text('Done.')];
    }),
    [echo]
  );
  let checkpoint: string | null = null;
  let waiting = true;
  const steer = async () => {
    if (!waiting) {
      return [];
    }

    waiting = false;
    checkpoint = await chat.svc.latestCheckpointId('T');

    return [{ content: 'also this', record: () => chat.events.push({ type: 'title', title: 'recorded' }) }];
  };

  await chat.svc.send({ ...chat.opts, steer }, 'go', chat.emit);
  assert.deepEqual(seen[1], ['human:go', 'ai:', 'tool:echo:hi', 'human:also this']);
  const at = types(chat.events).indexOf('title');
  assert.ok(at > types(chat.events).indexOf('tool_end'), 'recorded after the tool finished');
  assert.ok(at < types(chat.events).lastIndexOf('token'), 'and before the reply to it');

  await chat.checkpointer.truncateTo('T', checkpoint);
  chat.svc.resetThread('T');
  await chat.svc.send(chat.opts, 'instead', chat.emit);
  assert.deepEqual(seen.at(-1), ['human:go', 'ai:', 'tool:echo:hi', 'human:instead']);
});

test('allowing network for the chat answers a mixed batch of waiting commands, and stops asking afterwards', async () => {
  const bash = tool(async ({ command }: { command: string }) => `ran:${command}`, {
    name: 'bash',
    description: 'shell',
    schema: z.object({ command: z.string(), network: z.boolean().optional(), unsandboxed: z.boolean().optional() })
  });
  const networkApprovals = new NetworkApprovals();
  const two = [
    { content: '', tool_call_chunks: [{ id: 'n1', name: 'bash', args: JSON.stringify({ command: 'curl a', network: true }), index: 0 }] },
    { content: '', tool_call_chunks: [{ id: 'u1', name: 'bash', args: JSON.stringify({ command: 'ls', unsandboxed: true }), index: 1 }] }
  ];
  const chat = harness(new Scripted([two, [call('n2', 'bash', { command: 'curl b', network: true })], [text('Done.')]]), [bash], 'edits', networkApprovals);
  const opts = { ...chat.opts, threadId: 'net-batch', sandbox: { enabled: true, network: false } };
  await chat.svc.send(opts, 'go', chat.emit);
  const ask = chat.events.find((e) => e.type === 'interrupt') as EventOf<'interrupt'>;
  assert.equal(ask.requests.length, 2);

  networkApprovals.allow('net-batch');
  const after: AgentEvent[] = [];
  await chat.svc.resume(opts, [{ type: 'approve', scope: 'chat' }, { type: 'approve' }], (e) => after.push(e));
  assert.ok(!after.some((e) => e.type === 'error' || e.type === 'interrupt'), JSON.stringify(after));
  assert.equal(after.filter((e) => e.type === 'tool_end').length, 3);
  assert.deepEqual(after.at(-1), { type: 'run_end', threadId: 'net-batch', reason: 'done' });
});

test('a run started from inside a tool call is a run of its own: its events carry no sub-agent namespace', async () => {
  // A huddle expert is woken by the facilitator\'s tool call. LangGraph hands the caller\'s config to anything started inside it, which made the expert\'s whole run look like a sub-agent\'s (and drew nothing in its trace).
  const inner = harness(new Scripted([[text('inner answer')]]));
  const start = tool(
    async () => {
      await inner.svc.send({ ...inner.opts, threadId: 'inner' }, 'go', inner.emit);

      return 'started';
    },
    { name: 'start', description: 'starts another chat', schema: z.object({}) }
  );
  const outer = harness(new Scripted([[call('c1', 'start', {})], [text('done')]]), [start]);
  await outer.svc.send(outer.opts, 'go', outer.emit);
  const tokens = inner.events.filter((e) => e.type === 'token') as Extract<AgentEvent, { type: 'token' }>[];
  assert.ok(tokens.length > 0);
  assert.deepEqual(
    tokens.map((token) => token.ns),
    tokens.map(() => [])
  );
});

test('compacting one chat leaves the run of another chat with the same inputs alone', async () => {
  // Both chats work in one folder with one set of settings. A is inside a tool call while B's summary is being written.
  let release = () => {};
  const summarizing = new Promise<void>((resolve) => (release = resolve));
  let summaryStarted = () => {};
  const inSummary = new Promise<void>((resolve) => (summaryStarted = resolve));

  class Slow extends Scripted {
    override async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
      if (messages.length === 1) {
        summaryStarted();
        await summarizing;
        yield new ChatGenerationChunk({ text: 'Summary.', message: new AIMessageChunk('Summary.') });
      } else {
        yield* super._streamResponseChunks(messages);
      }
    }
  }

  let compacting: Promise<unknown> = Promise.resolve();
  const wait = tool(
    async () => {
      compacting = chat.svc.compact({ ...chat.opts, threadId: 'B' }, () => {});
      await inSummary;

      return 'waited';
    },
    { name: 'wait', description: 'wait', schema: z.object({}) }
  );
  const chat = harness(new Slow([[text('Hello B')], [call('w1', 'wait', {})], [text('The real answer.')]]), [wait]);
  await chat.svc.send({ ...chat.opts, threadId: 'B' }, 'hi', () => {});
  const run = chat.svc.send(chat.opts, 'go', chat.emit);
  await Promise.race([run, new Promise((resolve) => setTimeout(resolve, 3000).unref())]);
  release();
  await Promise.all([run, compacting]);
  assert.equal(
    chat.events
      .filter((e) => e.type === 'token')
      .map((e) => (e as EventOf<'token'>).text)
      .join(''),
    'The real answer.'
  );
  assert.ok(!chat.events.some((e) => e.type === 'compacted'));
});

test('a tool switched on between two messages is there for the second', async () => {
  const on = [echo];
  const later = tool(async () => 'late', { name: 'later', description: 'later', schema: z.object({}) });
  const chat = harness(new Scripted([[text('one')], [call('l1', 'later', {})], [text('two')]]), on);
  await chat.svc.send(chat.opts, 'first', chat.emit);
  on.push(later as never);
  await chat.svc.send(chat.opts, 'second', chat.emit);
  assert.equal((chat.events.find((e) => e.type === 'tool_end') as EventOf<'tool_end'>)?.output, 'late');
});

test('multi_edit is announced before it changes the file, so the file can be remembered as it was', async () => {
  const chat = harness(
    new Scripted([[call('m1', 'multi_edit', { path: 'a.txt', edits: [{ old_string: 'before', new_string: 'after' }] })], [text('ok')]]),
    editTools()
  );
  writeFileSync(join(chat.workspace, 'a.txt'), 'before');
  let seen = '';
  await chat.svc.send({ ...chat.opts, mode: 'code' }, 'go', (e) => {
    if (e.type === 'tool_start') {
      seen = readFileSync(join(chat.workspace, 'a.txt'), 'utf8');
    }
  });
  assert.equal(seen, 'before');
  assert.equal(readFileSync(join(chat.workspace, 'a.txt'), 'utf8'), 'after');
});

test('a failed multi_edit is one error tool_end and earns no edit credit', async () => {
  const missing = { path: 'missing.ts', edits: [{ old_string: 'before', new_string: 'after' }] };
  const chat = harness(new Scripted([[call('bad-edit', 'multi_edit', missing)], [call('checks', 'run_checks', {})], [text('blocked')]]), editTools());
  await chat.svc.send({ ...chat.opts, mode: 'code' }, 'go', chat.emit);
  const failures = chat.events.filter((event) => event.type === 'tool_end' && event.name === 'multi_edit');
  assert.equal(failures.length, 1);
  assert.equal((failures[0] as EventOf<'tool_end'>).error, true);
  assert.doesNotMatch((chat.events.find((event) => event.type === 'tool_end' && event.name === 'run_checks') as EventOf<'tool_end'>).output, /reviewer/);
});

test('failed repeated multi_edit calls stay errors and are not treated as project changes', async () => {
  const args = { path: 'missing.ts', edits: [{ old_string: 'before', new_string: 'after' }] };
  const chat = harness(
    new Scripted([[call('bad-1', 'multi_edit', args)], [call('bad-2', 'multi_edit', args)], [call('bad-3', 'multi_edit', args)], [text('blocked')]]),
    editTools()
  );
  await chat.svc.send({ ...chat.opts, mode: 'code' }, 'go', chat.emit);
  const failures = chat.events.filter((event) => event.type === 'tool_end' && event.name === 'multi_edit');
  assert.equal(failures.length, 3);
  assert.ok(failures.every((event) => (event as EventOf<'tool_end'>).error));
});

test('nested project guidance defers the first write, then permits a fresh retry', async () => {
  const chat = harness(
    new Scripted([
      [call('w1', 'write_file', { file_path: '/src/sub/file.ts', content: 'after' })],
      [call('w2', 'write_file', { file_path: '/src/sub/file.ts', content: 'after' })],
      [text('Done.')]
    ])
  );
  mkdirSync(join(chat.workspace, 'src', 'sub'), { recursive: true });
  writeFileSync(join(chat.workspace, 'src', 'sub', 'AGENTS.md'), 'Keep this module pure.');
  writeFileSync(join(chat.workspace, 'src', 'sub', 'file.ts'), 'before');

  await chat.svc.send({ ...chat.opts, mode: 'code' }, 'change it', chat.emit);

  const ends = chat.events.filter((event) => event.type === 'tool_end') as EventOf<'tool_end'>[];
  assert.equal(ends.length, 2);
  assert.equal(ends[0].error, true);
  assert.match(ends[0].output, /Keep this module pure/);
  assert.match(ends[0].output, /did not write anything/);
  assert.notEqual(ends[1].error, true);
  assert.equal(readFileSync(join(chat.workspace, 'src', 'sub', 'file.ts'), 'utf8'), 'after');
});

test('successful nested reads append local guidance once while it remains visible', async () => {
  const modelInputs: string[] = [];
  const chat = harness(
    new Scripted((messages, turn) => {
      modelInputs.push(JSON.stringify(messages));
      if (turn === 0) {
        return [call('r1', 'read_file', { file_path: '/src/sub/file.ts' })];
      }

      if (turn === 1) {
        return [call('r2', 'read_file', { file_path: '/src/sub/file.ts' })];
      }

      return [text('Read.')];
    })
  );
  mkdirSync(join(chat.workspace, 'src', 'sub'), { recursive: true });
  writeFileSync(join(chat.workspace, 'src', 'sub', 'AGENTS.md'), 'Use the local naming convention.');
  writeFileSync(join(chat.workspace, 'src', 'sub', 'file.ts'), 'const value = 1;');

  await chat.svc.send({ ...chat.opts, mode: 'code' }, 'inspect twice', chat.emit);

  const ends = chat.events.filter((event) => event.type === 'tool_end') as EventOf<'tool_end'>[];
  assert.equal(ends.length, 2);
  assert.match(ends[0].output, /Use the local naming convention/);
  assert.match(ends[1].output, /Use the local naming convention/, 'saved history keeps the complete read and current local guidance');
  assert.match(modelInputs[2], /Unchanged since your recent read_file/, 'the pointer is sent only after its source survives the final projection');
});

test('a rule update after a read defers the stale write until the new version is visible', async () => {
  let instructions = '';
  const chat = harness(
    new Scripted((_messages, turn) => {
      if (turn === 0) {
        return [call('r1', 'read_file', { file_path: '/src/sub/file.ts' })];
      }

      if (turn === 1) {
        writeFileSync(instructions, 'Updated rule.');

        return [call('w1', 'write_file', { file_path: '/src/sub/file.ts', content: 'after' })];
      }

      if (turn === 2) {
        return [call('w2', 'write_file', { file_path: '/src/sub/file.ts', content: 'after' })];
      }

      return [text('Done.')];
    })
  );
  mkdirSync(join(chat.workspace, 'src', 'sub'), { recursive: true });
  instructions = join(chat.workspace, 'src', 'sub', 'AGENTS.md');
  writeFileSync(instructions, 'First rule.');
  writeFileSync(join(chat.workspace, 'src', 'sub', 'file.ts'), 'before');

  await chat.svc.send({ ...chat.opts, mode: 'code' }, 'change it', chat.emit);

  const ends = chat.events.filter((event) => event.type === 'tool_end') as EventOf<'tool_end'>[];
  assert.equal(ends[1].error, true);
  assert.match(ends[1].output, /Updated rule/);
  assert.notEqual(ends[2].error, true);
  assert.equal(readFileSync(join(chat.workspace, 'src', 'sub', 'file.ts'), 'utf8'), 'after');
});

test('the file backend keeps read-only added-root denials authoritative', async () => {
  let added = '';
  const chat = harness(new Scripted(() => [call('w1', 'write_file', { file_path: `${added}/sub/file.ts`, content: 'after' })]));
  added = join(chat.workspace, 'readonly');
  mkdirSync(join(added, 'sub'), { recursive: true });
  writeFileSync(join(added, 'sub', 'AGENTS.md'), 'Never write this file.');
  writeFileSync(join(added, 'sub', 'file.ts'), 'before');

  await chat.svc.send({ ...chat.opts, mode: 'code', folders: [added], readOnlyFolders: true }, 'change it', chat.emit);

  const end = chat.events.find((event) => event.type === 'tool_end') as EventOf<'tool_end'>;
  assert.equal(end.error, true);
  assert.doesNotMatch(end.output, /local project instructions/);
  assert.equal(readFileSync(join(added, 'sub', 'file.ts'), 'utf8'), 'before');
});

test('plan mode denial remains authoritative ahead of scoped guidance', async () => {
  const script = new Scripted([[call('w1', 'write_file', { file_path: '/src/sub/file.ts', content: 'after' })], [text('Done.')]]);
  const chat = harness(script);
  mkdirSync(join(chat.workspace, 'src', 'sub'), { recursive: true });
  writeFileSync(join(chat.workspace, 'src', 'sub', 'AGENTS.md'), 'Do not write before review.');
  writeFileSync(join(chat.workspace, 'src', 'sub', 'file.ts'), 'before');
  chat.svc = new AgentService({ resolveModel: () => script, isPlanning: () => true });

  await chat.svc.send({ ...chat.opts, mode: 'code' }, 'change it', chat.emit);

  const end = chat.events.find((event) => event.type === 'tool_end') as EventOf<'tool_end'>;
  assert.equal(end.error, true);
  assert.match(end.output, /Plan mode is on/);
  assert.equal(readFileSync(join(chat.workspace, 'src', 'sub', 'file.ts'), 'utf8'), 'before');
});

test('D4d plan denial emits an error before any workspace change', async () => {
  const script = new Scripted([
    [call('d4d-plan-write', 'write_file', { file_path: '/src/value.ts', content: 'changed' })],
    [text('I will wait for approval.')]
  ]);
  const chat = harness(script);
  mkdirSync(join(chat.workspace, 'src'), { recursive: true });
  writeFileSync(join(chat.workspace, 'src', 'value.ts'), 'original');
  chat.svc = new AgentService({ resolveModel: () => script, isPlanning: () => true });

  await chat.svc.send({ ...chat.opts, mode: 'code' }, 'Do not edit before approval.', chat.emit);

  const events = types(chat.events);
  const callStart = events.indexOf('tool_start');
  const toolEnd = events.indexOf('tool_end');
  assert.ok(callStart >= 0 && toolEnd > callStart, events.join(', '));
  assert.deepEqual(events.slice(-3), ['tool_end', 'token', 'run_end'], JSON.stringify(chat.events));
  const denied = chat.events.find((event) => event.type === 'tool_end') as EventOf<'tool_end'>;
  assert.equal(denied.error, true);
  assert.match(denied.output, /Plan mode is on/);
  assert.equal(readFileSync(join(chat.workspace, 'src', 'value.ts'), 'utf8'), 'original');
});

test('D4d steering survives two manual compactions in the scripted Code thread', async () => {
  const inputs: string[] = [];
  const script = new Scripted((messages, index) => {
    inputs.push(JSON.stringify(messages));

    return index === 0 ? [call('d4d-echo', 'echo', { word: 'started' })] : [text('Summary ready.')];
  });
  const chat = harness(script, [echo]);
  let sentCorrection = false;
  const steer = async () => {
    if (sentCorrection) {
      return [];
    }

    sentCorrection = true;

    return [{ content: 'Preserve the existing public API exactly.', record: () => {} }];
  };

  const options = { ...chat.opts, mode: 'code' as const, steer };

  await chat.svc.send(options, 'Inspect the public API.', chat.emit);
  await chat.svc.compact(options, chat.emit);
  await chat.svc.compact(options, chat.emit);

  assert.ok(chat.events.filter((event) => event.type === 'compacted').length >= 2);
  assert.ok(inputs.length >= 4, `expected initial run and two summaries, saw ${inputs.length} calls`);
  const secondCompactionInput = inputs.at(-1) ?? '';
  assert.match(secondCompactionInput, /Mempengy continuation context/);
  assert.match(secondCompactionInput, /Preserve the existing public API exactly/);
  assert.deepEqual(chat.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
});

test('D4d approval after a user edit preserves the new bytes and rejects the stale edit', async () => {
  const script = new Scripted([
    [call('d4d-read', 'inspect_file', { file_path: '/src/value.ts' })],
    [call('d4d-edit', 'multi_edit', { path: 'src/value.ts', edits: [{ old_string: 'original', new_string: 'agent edit' }] })],
    [text('The file changed while the edit awaited approval.')]
  ]);
  const chat = harness(script, []);
  mkdirSync(join(chat.workspace, 'src'), { recursive: true });
  const file = join(chat.workspace, 'src', 'value.ts');
  writeFileSync(file, 'original');

  const read = tool(
    async ({ file_path }: { file_path: string }, config: { configurable?: { thread_id?: string } }) => {
      const absolute = join(chat.workspace, file_path.replace(/^\/+/, ''));
      noteFile(absolute, config.configurable?.thread_id ?? 'T');

      return readFileSync(absolute, 'utf8');
    },
    { name: 'inspect_file', description: 'record the file version before proposing an edit', schema: z.object({ file_path: z.string() }) }
  );
  chat.svc = new AgentService({ resolveModel: () => script, tools: () => [read, ...editTools()] });
  const options = { ...chat.opts, mode: 'code' as const, permission: 'ask' as const };

  await chat.svc.send(options, 'Read and update the file.', chat.emit);
  assert.deepEqual(types(chat.events).slice(-2), ['interrupt', 'run_end'], JSON.stringify(chat.events));
  assert.equal(readFileSync(file, 'utf8'), 'original');
  writeFileSync(file, 'user edit');

  const resumed: AgentEvent[] = [];
  await chat.svc.resume(options, [{ type: 'approve' }], (event) => resumed.push(event));

  const editResult = resumed.find((event) => event.type === 'tool_end' && event.name === 'multi_edit') as EventOf<'tool_end'>;
  assert.equal(editResult.error, true);
  assert.match(editResult.output, /changed since you last read it/);
  assert.equal(readFileSync(file, 'utf8'), 'user edit');
  assert.deepEqual(resumed.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
});

test('D4d a check that finishes before a later edit remains historical evidence', async () => {
  const script = new Scripted([
    [call('d4d-first-edit', 'multi_edit', { path: 'src/value.ts', edits: [{ old_string: 'original', new_string: 'checked' }] })],
    [call('d4d-late-check', 'run_checks', {})],
    [call('d4d-later-edit', 'multi_edit', { path: 'src/value.ts', edits: [{ old_string: 'checked', new_string: 'final' }] })],
    [text('The last edit needs a fresh check.')]
  ]);
  const chat = harness(script, []);
  const file = join(chat.workspace, 'src', 'value.ts');
  mkdirSync(join(chat.workspace, 'src'), { recursive: true });
  writeFileSync(file, 'original');
  const runChecks = tool(
    async () => [
      'All configured checks passed.',
      { checkReport: { root: chat.workspace, scope: 'all', unmatched: [], rows: [{ id: 'test:0', name: 'test', status: 'passed', exitCode: 0 }] } }
    ],
    {
      name: 'run_checks',
      description: 'return a scripted passing check report',
      schema: z.object({}),
      responseFormat: 'content_and_artifact'
    }
  );
  const snapshots = {
    async track(root: string) {
      return `${root}:${readFileSync(file, 'utf8')}`;
    },
    async diff(_root: string) {
      return { files: [{ path: 'src/value.ts', status: 'M' as const, additions: 1, deletions: 1 }], additions: 1, deletions: 1, truncated: false };
    }
  };
  chat.svc = new AgentService({ resolveModel: () => script, tools: () => [...editTools(), runChecks], snapshots: snapshots as never });
  await chat.svc.send({ ...chat.opts, mode: 'code' }, 'Update and check the file.', chat.emit);

  const toolNames = chat.events.filter((event) => event.type === 'tool_start').map((event) => (event as EventOf<'tool_start'>).call.name);
  assert.deepEqual(toolNames, ['multi_edit', 'run_checks', 'multi_edit']);
  assert.equal(readFileSync(file, 'utf8'), 'final');
  const built = [
    ...(
      chat.svc as unknown as { agents: Map<string, { agent: { getState(config: unknown): Promise<{ values: { messages: BaseMessage[] } }> } }> }
    ).agents.values()
  ][0];
  assert.ok(built);
  const checkpoint = await built.agent.getState({ configurable: { thread_id: 'T' } });
  const verification = verificationFor(checkpoint.values.messages);
  const root = verification.roots.get(chat.workspace);
  assert.ok(root);
  assert.equal(root.checks.size, 0, 'the later edit invalidates the earlier passing check');
  assert.equal(root.historicalChecks.length, 1);
  assert.equal(root.historicalChecks[0].rows[0].status, 'passed');
  assert.equal(root.paths[0], 'src/value.ts');
});

test('the guarded general-purpose helper checks its own visible history', async () => {
  const chat = harness(
    new Scripted([
      [call('r1', 'read_file', { file_path: '/src/sub/file.ts' })],
      [call('t1', 'task', { description: 'Edit src/sub/file.ts.', subagent_type: 'general-purpose' })],
      [call('w1', 'write_file', { file_path: '/src/sub/file.ts', content: 'after' })],
      [call('w2', 'write_file', { file_path: '/src/sub/file.ts', content: 'after' })],
      [text('The file is changed.')],
      [text('Done.')]
    ])
  );
  mkdirSync(join(chat.workspace, 'src', 'sub'), { recursive: true });
  writeFileSync(join(chat.workspace, 'src', 'sub', 'AGENTS.md'), 'Keep the module pure.');
  writeFileSync(join(chat.workspace, 'src', 'sub', 'file.ts'), 'before');

  await chat.svc.send({ ...chat.opts, mode: 'code' }, 'inspect then delegate', chat.emit);

  const helperEnds = chat.events.filter((event) => event.type === 'tool_end' && event.ns.length > 0) as EventOf<'tool_end'>[];
  assert.equal(helperEnds.length, 2);
  assert.equal(helperEnds[0].error, true);
  assert.match(helperEnds[0].output, /Keep the module pure/);
  assert.notEqual(helperEnds[1].error, true);
  assert.equal(readFileSync(join(chat.workspace, 'src', 'sub', 'file.ts'), 'utf8'), 'after');
});

// A Code chat's `general-purpose` helper is the app's own and a Work chat's is the framework's: each gets its steering its own way.
for (const mode of ['work', 'code'] as const) {
  test(`a message for a sub-agent reaches that one alone, even at its final answer, and the main agent is told (${mode})`, async () => {
    const seen = new Map<string, string[]>();
    const reports: string[] = [];
    const delegate = (id: string, description: string, type: string, index: number) => ({
      id,
      name: 'task',
      args: JSON.stringify({ description, subagent_type: type }),
      index
    });
    const chat = harness(
      new Scripted((messages) => {
        const humans = messages.filter((message) => message.getType() === 'human').map((message) => message.text);
        const results = messages.filter((message) => message.getType() === 'tool');
        if (humans[0] === 'go') {
          if (results.length) {
            reports.push(...results.map((message) => message.text));

            return [text('Done.')];
          }

          return [{ content: '', tool_call_chunks: [delegate('r1', 'Topic R', 'researcher', 0), delegate('g1', 'Topic G', 'general-purpose', 1)] }];
        }

        seen.set(humans[0], humans);
        // The general-purpose one works with a tool first; the researcher answers at once.
        if (humans[0] === 'Topic G' && !results.length) {
          return [call('e1', 'echo', { word: 'hi' })];
        }

        return [text(`Report on ${humans.join(' + ')}`)];
      }),
      [echo]
    );
    const asked: Record<string, number> = {};
    const steer = async (task?: string) => {
      if (!task) {
        return [];
      }

      // The second time each is asked: after the researcher's answer, and after the other's tool result.
      asked[task] = (asked[task] ?? 0) + 1;

      return asked[task] === 2
        ? [{ content: `more for ${task}`, record: () => chat.events.push({ type: 'sub_message', task, text: `more for ${task}` }) }]
        : [];
    };

    await chat.svc.send({ ...chat.opts, mode, steer }, 'go', chat.emit);

    assert.deepEqual(seen.get('Topic R'), ['Topic R', 'more for r1']);
    assert.deepEqual(seen.get('Topic G'), ['Topic G', 'more for g1']);
    const sent = chat.events.filter((e) => e.type === 'sub_message') as EventOf<'sub_message'>[];
    assert.deepEqual(sent.map((e) => e.task).sort(), ['g1', 'r1']);
    const models = chat.events.filter((e) => e.type === 'sub_model') as EventOf<'sub_model'>[];
    assert.deepEqual(models.map((e) => `${e.task}=${e.model}`).sort(), ['g1=x', 'r1=x'], 'each says once what it runs on');
    assert.equal(reports.length, 2);
    assert.match(reports[0], /^Report on Topic R \+ more for r1\n\nWhile this helper ran[\s\S]*- more for r1$/);
    assert.match(reports[1], /- more for g1$/);
  });
}

test('a helper with a model of its own says so, and one whose model cannot load names the chat model', async () => {
  const delegation = {
    content: '',
    tool_call_chunks: [{ id: 'r1', name: 'task', args: JSON.stringify({ description: 'Topic', subagent_type: 'researcher' }), index: 0 }]
  };
  const workspace = mkdtempSync(join(tmpdir(), 'pengy-run-'));
  for (const [isLoadable, expected] of [
    [true, 'p:small'],
    [false, 'x']
  ] as const) {
    const script = new Scripted((messages) => {
      const first = messages.find((message) => message.getType() === 'human')?.text;

      return first === 'go' && !messages.some((message) => message.getType() === 'tool') ? [delegation] : [text('Done.')];
    });
    const svc = new AgentService({
      resolveModel: async (id) => {
        if (id === 'p:small' && !isLoadable) {
          throw new Error('no key');
        }

        return script;
      },
      helperModels: () => ({ research: 'p:small' })
    });
    const events: AgentEvent[] = [];
    await svc.send({ threadId: `model-${isLoadable}`, workspace, model: 'x', permission: 'auto', steer: async () => [] }, 'go', (e) => events.push(e));
    assert.equal((events.find((e) => e.type === 'sub_model') as EventOf<'sub_model'> | undefined)?.model, expected);
  }
});

for (const caller of ['the chat', 'a sub-agent'] as const) {
  test(`adding a connector from ${caller}: the chat waits for the user, a sub-agent is refused without a card`, async () => {
    const added: string[] = [];
    let refusals = 0;
    const connectorAdd = tool(
      async ({ name }: { name: string }, config: { configurable?: { ls_agent_type?: string } }) => {
        if (config.configurable?.ls_agent_type === 'subagent') {
          refusals++;

          return 'refused';
        }

        added.push(name);

        return 'added';
      },
      { name: 'connector_add', description: 'add', schema: z.object({ name: z.string() }) }
    );
    const add = call('c1', 'connector_add', { name: 'web' });
    const delegate = call('d1', 'task', { description: 'add it', subagent_type: 'general-purpose' });
    const load = call('u1', 'use_tools', { groups: ['settings'] });
    const steps = caller === 'the chat' ? [[load], [add], [text('done')]] : [[load], [delegate], [add], [text('refused')], [text('done')]];
    const chat = harness(new Scripted(steps), [...toolGroupTools(['settings']), connectorAdd]);
    await chat.svc.send(chat.opts, 'hi', chat.emit);

    const asked = chat.events.filter((event) => event.type === 'interrupt');
    assert.equal(asked.length, caller === 'the chat' ? 1 : 0);
    assert.equal(refusals, caller === 'the chat' ? 0 : 1);
    assert.deepEqual(added, []);
    if (caller === 'the chat') {
      await chat.svc.resume(chat.opts, [{ type: 'approve' }], chat.emit);
      assert.deepEqual(added, ['web']);
    }
  });
}
