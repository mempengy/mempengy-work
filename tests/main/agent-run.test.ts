// Characterization of AgentService.run(): a scripted model drives the real agent, and what comes out is the stream of events the interface depends on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { tool } from 'langchain';
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { AgentService } from '../../src/main/agent/service';
import { allowChatNetwork } from '../../src/main/agent/shell-network-approval';
import { editTools } from '../../src/main/agent/tools/edit-tools';
import { documentTools } from '../../src/main/agent/tools/doc-tools';
import { askTools } from '../../src/main/agent/tools/ask-tools';
import type { AgentEvent, PermissionMode } from '../../src/shared/events';

type Chunk = ConstructorParameters<typeof AIMessageChunk>[0];

/** One model call = a list of chunks, streamed in order. Calls beyond the script repeat its last step. */
class Scripted extends BaseChatModel {
  calls = 0;
  constructor(private steps: Chunk[][] | ((messages: any[], call: number) => Chunk[])) {
    super({});
  }

  _llmType() {
    return 'scripted';
  }

  bindTools() {
    return this as any;
  }

  private next(m: any[]): Chunk[] {
    const n = this.calls++;

    return typeof this.steps === 'function' ? this.steps(m, n) : this.steps[Math.min(n, this.steps.length - 1)];
  }

  async _generate(m: any[]): Promise<any> {
    const chunks = this.next(m);

    return {
      generations: [
        { message: new AIMessageChunk({ content: chunks.map((c) => (typeof (c as any).content === 'string' ? (c as any).content : '')).join('') }), text: '' }
      ]
    };
  }

  async *_streamResponseChunks(m: any[]): AsyncGenerator<ChatGenerationChunk> {
    for (const c of this.next(m)) {
      yield new ChatGenerationChunk({ text: typeof (c as any).content === 'string' ? (c as any).content : '', message: new AIMessageChunk(c) });
    }
  }
}

const call = (id: string, name: string, args: object): Chunk => ({ content: '', tool_call_chunks: [{ id, name, args: JSON.stringify(args), index: 0 }] });
const text = (s: string): Chunk => ({ content: s });

function harness(model: Scripted, tools: any[] = [], mode: PermissionMode = 'auto') {
  const workspace = mkdtempSync(join(tmpdir(), 'pengy-run-'));
  const svc = new AgentService({ resolveModel: () => model as any, tools: () => tools });
  const opts = { threadId: 'T', workspace, model: 'x', permission: mode };
  const events: AgentEvent[] = [];
  const emit = (e: AgentEvent) => events.push(e);

  return { svc, opts, events, emit, workspace };
}

const types = (evs: AgentEvent[]) => evs.filter((e) => e.type !== 'model_status').map((e) => e.type);
const echo = tool(async ({ word }: any) => 'echo:' + word, { name: 'echo', description: 'echo', schema: z.object({ word: z.string() }) });

test('a plain answer streams as tokens between run_start and run_end, with the context usage', async () => {
  const h = harness(new Scripted([[text('Hello '), { content: 'world', usage_metadata: { input_tokens: 42, output_tokens: 2, total_tokens: 44 } }]]));
  await h.svc.send(h.opts, 'hi', h.emit);
  assert.equal(h.events[0].type, 'run_start');
  assert.deepEqual(h.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
  assert.equal(
    h.events
      .filter((e) => e.type === 'token')
      .map((e: any) => e.text)
      .join(''),
    'Hello world'
  );
  const usage = h.events.find((e) => e.type === 'usage') as any;
  assert.equal(usage.input, 42);
  assert.ok(usage.limit > 0);
});

test("the model's reasoning arrives as thought events, apart from the answer", async () => {
  const h = harness(
    new Scripted([
      [
        { content: '', additional_kwargs: { reasoning_content: 'Let me think. ' } },
        { content: '', additional_kwargs: { reasoning_content: 'Done.' } },
        text('Answer')
      ]
    ])
  );
  await h.svc.send(h.opts, 'hi', h.emit);
  assert.equal(
    h.events
      .filter((e) => e.type === 'thought')
      .map((e: any) => e.text)
      .join(''),
    'Let me think. Done.'
  );
  assert.equal(
    h.events
      .filter((e) => e.type === 'token')
      .map((e: any) => e.text)
      .join(''),
    'Answer'
  );
});

test('a tool call is announced once, finished with its output, and the model carries on', async () => {
  const h = harness(new Scripted([[call('c1', 'echo', { word: 'hi' })], [text('It said hi.')]]), [echo]);
  await h.svc.send(h.opts, 'go', h.emit);
  const start = h.events.filter((e) => e.type === 'tool_start') as any[];
  const end = h.events.filter((e) => e.type === 'tool_end') as any[];
  assert.equal(start.length, 1);
  assert.deepEqual(start[0].call, { id: 'c1', name: 'echo', args: { word: 'hi' } });
  assert.equal(end.length, 1);
  assert.equal(end[0].output, 'echo:hi');
  assert.equal(end[0].id, 'c1');
  assert.ok(!end[0].error);
  assert.ok(h.events.indexOf(start[0]) < h.events.indexOf(end[0]));
  assert.deepEqual(
    types(h.events).filter((t) => t === 'run_start' || t === 'run_end'),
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
  const h = harness(new Scripted([[call('c1', 'boom', {})], [text('ok')]]), [boom]);
  await h.svc.send(h.opts, 'go', h.emit);
  assert.deepEqual(
    types(h.events).filter((t) => t !== 'tool_draft'),
    ['run_start', 'tool_start', 'error']
  );
  assert.equal((h.events.at(-1) as any).message, 'nope');
});

test('a file change waits for approval; approving runs it and the run finishes', async () => {
  const h = harness(new Scripted([[call('w1', 'write_file', { file_path: '/note.txt', content: 'hello' })], [text('Written.')]]), [], 'ask');
  await h.svc.send(h.opts, 'write it', h.emit);
  const ask = h.events.find((e) => e.type === 'interrupt') as any;
  assert.equal(ask.requests.length, 1);
  assert.equal(ask.requests[0].call.name, 'write_file');
  assert.deepEqual(ask.requests[0].allowed, ['approve', 'edit', 'reject']);
  assert.deepEqual(h.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'interrupted' });
  assert.ok(!existsSync(join(h.workspace, 'note.txt')), 'nothing is written before the decision');

  const after: AgentEvent[] = [];
  await h.svc.resume(h.opts, [{ type: 'approve' }], (e) => after.push(e));
  assert.equal(readFileSync(join(h.workspace, 'note.txt'), 'utf8'), 'hello');
  assert.deepEqual(after.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
  assert.ok(after.some((e) => e.type === 'tool_end'));
  assert.equal(after.filter((e) => e.type === 'tool_start').length, 0, 'the call is not announced a second time after the resume');
});

test('rejecting a file change leaves the disk alone and the model is told', async () => {
  const h = harness(new Scripted([[call('w1', 'write_file', { file_path: '/note.txt', content: 'hello' })], [text('Understood.')]]), [], 'ask');
  await h.svc.send(h.opts, 'write it', h.emit);
  const after: AgentEvent[] = [];
  await h.svc.resume(h.opts, [{ type: 'reject', message: 'No thanks.' }], (e) => after.push(e));
  assert.ok(!existsSync(join(h.workspace, 'note.txt')));
  assert.ok(after.some((e) => e.type === 'token' && e.text.includes('Understood')));
  assert.deepEqual(after.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
});

test('ask_user pauses the run with the questions, and the answers resume it', async () => {
  const questions = [{ header: 'Tone', question: 'Which tone?', multiSelect: false, options: [{ label: 'Warm' }, { label: 'Formal' }] }];
  const h = harness(new Scripted([[call('q1', 'ask_user', { questions })], [text('Warm it is.')]]), askTools());
  await h.svc.send(h.opts, 'write', h.emit);
  const ask = h.events.find((e) => e.type === 'ask') as any;
  assert.equal(ask.callId, 'q1');
  assert.equal(ask.questions[0].question, 'Which tone?');
  assert.deepEqual(h.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'interrupted' });
  assert.ok(!h.events.some((e) => e.type === 'interrupt'), 'a question is not an approval');

  const after: AgentEvent[] = [];
  await h.svc.answer(h.opts, [{ question: 'Which tone?', selected: ['Warm'] }], (e) => after.push(e));
  const end = after.find((e) => e.type === 'tool_end') as any;
  assert.match(end.output, /Which tone\? → Warm/);
  assert.deepEqual(after.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
});

test('a successful a2ui_show also sends the validated surface to the chat', async () => {
  const show = tool(async () => 'shown', {
    name: 'a2ui_show',
    description: 'show',
    schema: z.object({ title: z.string(), root: z.string(), components: z.array(z.any()), data: z.any().optional() })
  });
  const args = { title: 'KPIs', root: 'r', components: [{ id: 'r', type: 'Text' }], data: { a: 1 } };
  const h = harness(new Scripted([[call('v1', 'a2ui_show', args)], [text('Here.')]]), [show]);
  await h.svc.send(h.opts, 'show', h.emit);
  const ev = h.events.find((e) => e.type === 'a2ui') as any;
  assert.deepEqual(JSON.parse(ev.surface), args);
});

test('a section being written is shown as it grows, before its tool call completes', async () => {
  const section = tool(async () => 'saved', {
    name: 'artifact_section',
    description: 's',
    schema: z.object({ artifact_id: z.number(), heading: z.string(), markdown: z.string() })
  });
  const pieces = ['{"artifact_id": 7, "heading": "Intro", "markdown": "First ', 'words', ' and more"}'];
  const chunks: Chunk[] = pieces.map((p, i) => ({
    content: '',
    tool_call_chunks: [{ ...(i === 0 ? { id: 's1', name: 'artifact_section' } : {}), args: p, index: 0 }]
  }));
  const h = harness(new Scripted([chunks, [text('Done.')]]), [section]);
  await h.svc.send(h.opts, 'write', h.emit);
  const drafts = h.events.filter((e) => e.type === 'artifact_draft') as any[];
  assert.ok(drafts.length >= 1);
  assert.equal(drafts[0].artifactId, 7);
  assert.equal(drafts[0].heading, 'Intro');
  assert.ok(drafts[0].markdown.startsWith('First'));
  assert.ok(h.events.findIndex((e) => e.type === 'artifact_draft') < h.events.findIndex((e) => e.type === 'tool_end'));
});

test('any tool call being written is reported by name and size before it completes', async () => {
  const edit = tool(async () => 'ok', { name: 'artifact_edit', description: 'e', schema: z.object({ artifact_id: z.number(), text: z.string() }) });
  const pieces = ['{"artifact_id": 9, "text": "', 'x'.repeat(50), '"}'];
  const chunks: Chunk[] = pieces.map((p, i) => ({
    content: '',
    tool_call_chunks: [{ ...(i === 0 ? { id: 'e1', name: 'artifact_edit' } : {}), args: p, index: 0 }]
  }));
  const h = harness(new Scripted([chunks, [text('Done.')]]), [edit]);
  await h.svc.send(h.opts, 'edit', h.emit);
  const drafts = h.events.filter((e) => e.type === 'tool_draft') as any[];
  assert.ok(drafts.length >= 1);
  assert.equal(drafts[0].name, 'artifact_edit');
  assert.equal(drafts[0].chars, 0);
  assert.ok(h.events.findIndex((e) => e.type === 'tool_draft') < h.events.findIndex((e) => e.type === 'tool_start'));
});

test('a model that fails ends the run with its message', async () => {
  const bad = new Scripted([[]]);
  bad._streamResponseChunks = async function* () {
    throw new Error('model exploded');
  } as any;
  const h = harness(bad);
  await h.svc.send(h.opts, 'hi', h.emit);
  assert.deepEqual(h.events.at(-1), { type: 'error', message: 'model exploded' });
  assert.ok(!h.events.some((e) => e.type === 'run_end'));
});

test('stopping a run ends it as stopped, not as an error', async () => {
  const h = harness(new Scripted([[text('a')]]), [echo]);
  const slow = tool(
    async () => {
      await new Promise((r) => setTimeout(r, 300));

      return 'late';
    },
    { name: 'slow', description: 'slow', schema: z.object({}) }
  );
  const h2 = harness(new Scripted([[call('s1', 'slow', {})], [text('x')]]), [slow]);
  const run = h2.svc.send(h2.opts, 'go', h2.emit);
  await new Promise((r) => setTimeout(r, 100));
  h2.svc.stop('T');
  await run;
  assert.deepEqual(h2.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'stopped' });
  void h;
});

test('two delegations at once keep their events apart and tied to the call that started them', async () => {
  const research = tool(async ({ query }: any) => 'results for ' + query, {
    name: 'web_search',
    description: 'search',
    schema: z.object({ query: z.string() })
  });
  let first = true;
  const model = new Scripted((m) => {
    const sys = m
      .filter((x) => x._getType?.() === 'system')
      .map((x) => String(typeof x.content === 'string' ? x.content : JSON.stringify(x.content)))
      .join('\n');
    if (sys.includes('research assistant')) {
      const human = m
        .filter((x) => x._getType?.() === 'human')
        .map((x) => x.content)
        .join('|');
      if (m[m.length - 1]._getType?.() === 'tool') {
        return [text('REPORT for ' + human)];
      }

      return [
        {
          content: 'looking into ' + human,
          tool_call_chunks: [{ id: 'web-' + human.slice(-1), name: 'web_search', args: JSON.stringify({ query: human }), index: 0 }]
        }
      ];
    }

    if (first) {
      first = false;

      return [
        {
          content: 'go',
          tool_call_chunks: ['A', 'B'].map((x, i) => ({
            id: 'call' + x,
            name: 'task',
            args: JSON.stringify({ description: 'Topic ' + x, subagent_type: 'researcher' }),
            index: i
          }))
        }
      ];
    }

    return [text('all done')];
  });
  const h = harness(model, [research]);
  await h.svc.send(h.opts, 'go', h.emit);
  const sub = h.events.filter((e: any) => e.ns?.length) as any[];
  assert.ok(sub.length > 0);
  assert.ok(sub.every((e) => e.task === 'callA' || e.task === 'callB'));
  const a = sub
    .filter((e) => e.task === 'callA')
    .map((e) => (e.text ?? '') + (e.call?.args?.query ?? ''))
    .join('|');
  assert.ok(a.includes('Topic A') && !a.includes('Topic B'));
  const top = h.events.filter((e: any) => !e.ns?.length && e.type === 'tool_start').map((e: any) => e.call.name);
  assert.deepEqual(top, ['task', 'task']);
  assert.deepEqual(h.events.at(-1), { type: 'run_end', threadId: 'T', reason: 'done' });
});

test('a message sent mid-run reaches the model after the tool results, and rewinding to it keeps them', async () => {
  const seen: string[][] = [];
  const h = harness(
    new Scripted((m, n) => {
      seen.push(
        m
          .filter((x) => x.getType() !== 'system')
          .map((x) => `${x.getType()}:${typeof x.content === 'string' ? x.content : x.content.map((c: any) => c.text).join('')}`)
      );

      return n === 0 ? [call('c1', 'echo', { word: 'hi' })] : [text('Done.')];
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
    checkpoint = h.svc.latestCheckpointId('T');

    return [{ content: 'also this', record: () => h.events.push({ type: 'title', title: 'recorded' }) }];
  };

  await h.svc.send({ ...h.opts, steer }, 'go', h.emit);
  assert.deepEqual(seen[1], ['human:go', 'ai:', 'tool:echo:hi', 'human:also this']);
  const at = types(h.events).indexOf('title');
  assert.ok(at > types(h.events).indexOf('tool_end'), 'recorded after the tool finished');
  assert.ok(at < types(h.events).lastIndexOf('token'), 'and before the reply to it');

  await h.svc.rewindTo('T', checkpoint);
  await h.svc.send(h.opts, 'instead', h.emit);
  assert.deepEqual(seen.at(-1), ['human:go', 'ai:', 'tool:echo:hi', 'human:instead']);
});

test('allowing network for the chat answers a mixed batch of waiting commands, and stops asking afterwards', async () => {
  const bash = tool(async ({ command }: any) => 'ran:' + command, {
    name: 'bash',
    description: 'shell',
    schema: z.object({ command: z.string(), network: z.boolean().optional(), unsandboxed: z.boolean().optional() })
  });
  const two = [
    { content: '', tool_call_chunks: [{ id: 'n1', name: 'bash', args: JSON.stringify({ command: 'curl a', network: true }), index: 0 }] },
    { content: '', tool_call_chunks: [{ id: 'u1', name: 'bash', args: JSON.stringify({ command: 'ls', unsandboxed: true }), index: 1 }] }
  ];
  const h = harness(new Scripted([two, [call('n2', 'bash', { command: 'curl b', network: true })], [text('Done.')]]), [bash], 'edits');
  const opts = { ...h.opts, threadId: 'net-batch', sandbox: { enabled: true, network: false } };
  await h.svc.send(opts, 'go', h.emit);
  const ask = h.events.find((e) => e.type === 'interrupt') as any;
  assert.equal(ask.requests.length, 2);

  allowChatNetwork('net-batch');
  const after: AgentEvent[] = [];
  await h.svc.resume(opts, [{ type: 'approve', scope: 'chat' }, { type: 'approve' }], (e) => after.push(e));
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
    tokens.map((t) => t.ns),
    tokens.map(() => [])
  );
});

test('compacting one chat leaves the run of another chat with the same inputs alone', async () => {
  // Both chats work in one folder with one set of settings. A is inside a tool call while B's summary is being written.
  let release = () => {};
  const summarizing = new Promise<void>((r) => (release = r));
  let summaryStarted = () => {};
  const inSummary = new Promise<void>((r) => (summaryStarted = r));

  class Slow extends Scripted {
    override async *_streamResponseChunks(m: any[]): AsyncGenerator<ChatGenerationChunk> {
      if (m.length === 1) {
        summaryStarted();
        await summarizing;
        yield new ChatGenerationChunk({ text: 'Summary.', message: new AIMessageChunk('Summary.') });
      } else {
        yield* super._streamResponseChunks(m);
      }
    }
  }

  let compacting: Promise<unknown> = Promise.resolve();
  const wait = tool(
    async () => {
      compacting = h.svc.compact({ ...h.opts, threadId: 'B' }, () => {});
      await inSummary;

      return 'waited';
    },
    { name: 'wait', description: 'wait', schema: z.object({}) }
  );
  const h = harness(new Slow([[text('Hello B')], [call('w1', 'wait', {})], [text('The real answer.')]]), [wait]);
  await h.svc.send({ ...h.opts, threadId: 'B' }, 'hi', () => {});
  const run = h.svc.send(h.opts, 'go', h.emit);
  await Promise.race([run, new Promise((r) => setTimeout(r, 3000).unref())]);
  release();
  await Promise.all([run, compacting]);
  assert.equal(
    h.events
      .filter((e) => e.type === 'token')
      .map((e: any) => e.text)
      .join(''),
    'The real answer.'
  );
  assert.ok(!h.events.some((e) => e.type === 'compacted'));
});

test('a tool switched on between two messages is there for the second', async () => {
  const on = [echo];
  const later = tool(async () => 'late', { name: 'later', description: 'later', schema: z.object({}) });
  const h = harness(new Scripted([[text('one')], [call('l1', 'later', {})], [text('two')]]), on);
  await h.svc.send(h.opts, 'first', h.emit);
  on.push(later as never);
  await h.svc.send(h.opts, 'second', h.emit);
  assert.equal((h.events.find((e) => e.type === 'tool_end') as any)?.output, 'late');
});

test('multi_edit is announced before it changes the file, so the file can be remembered as it was', async () => {
  const h = harness(
    new Scripted([[call('m1', 'multi_edit', { path: 'a.txt', edits: [{ old_string: 'before', new_string: 'after' }] })], [text('ok')]]),
    editTools()
  );
  writeFileSync(join(h.workspace, 'a.txt'), 'before');
  let seen = '';
  await h.svc.send({ ...h.opts, mode: 'code' }, 'go', (e) => {
    if (e.type === 'tool_start') {
      seen = readFileSync(join(h.workspace, 'a.txt'), 'utf8');
    }
  });
  assert.equal(seen, 'before');
  assert.equal(readFileSync(join(h.workspace, 'a.txt'), 'utf8'), 'after');
});

test('a saved Word file is named beside the reply, whatever is in its name', async () => {
  const h = harness(
    new Scripted([
      [call('d1', 'write_docx', { path: 'my report', markdown: '# Hi' })],
      [call('d2', 'write_docx', { path: '../out', markdown: 'x' })],
      [text('ok')]
    ]),
    documentTools()
  );
  await h.svc.send(h.opts, 'go', h.emit);
  const [saved, refused] = h.events.filter((e) => e.type === 'tool_end') as any[];
  assert.deepEqual(saved.files, ['my report.docx']);
  assert.match(saved.output, /^Wrote my report\.docx \(4 characters/);
  assert.ok(existsSync(join(h.workspace, 'my report.docx')));
  assert.match(refused.output, /^Error/);
  assert.equal(refused.files, undefined);
});
