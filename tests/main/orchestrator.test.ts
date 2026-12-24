import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService, type AgentDeps } from '../../src/main/agent/service';
import { gitTools } from '../../src/main/agent/tools/git-tools';
import { createBuiltinProviders } from '../../src/main/agent/providers/registry';
import { Settings, type Cipher } from '../../src/main/settings';
import { chatModelOf, ORCHESTRATOR_OFF, type Orchestrator } from '../../src/shared/ipc/settings';
import type { AgentEvent, RunOptions } from '../../src/shared/events';

type Chunk = ConstructorParameters<typeof AIMessageChunk>[0];

const call = (id: string, name: string, args: object): Chunk => ({ content: '', tool_call_chunks: [{ id, name, args: JSON.stringify(args), index: 0 }] });
const delegate = (id = 't1', sub = 'builder') => call(id, 'task', { description: 'write new.txt', subagent_type: sub });
const writeNew = call('w1', 'write_file', { file_path: '/new.txt', content: 'hi' });

/** A scripted model that records the tools and the messages each call was given. */
class Scripted extends BaseChatModel {
  offered: string[][] = [];
  seen: string[] = [];
  constructor(private steps: Chunk[] = []) {
    super({});
  }

  _llmType() {
    return 'scripted';
  }

  bindTools(tools: { name?: string; function?: { name: string } }[]) {
    this.offered.push(tools.map((tool) => tool.name ?? tool.function?.name ?? '?'));

    return this;
  }

  async _generate(): Promise<ChatResult> {
    return { generations: [{ message: new AIMessageChunk({ content: 'ok' }), text: 'ok' }] };
  }

  async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    this.seen.push(messages.map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content))).join('\n'));
    const message = new AIMessageChunk(this.steps.shift() ?? { content: 'ok' });
    yield new ChatGenerationChunk({ text: typeof message.content === 'string' ? message.content : '', message });
  }
}

const roles = (change: Partial<Orchestrator> = {}): Orchestrator => ({ isOn: true, design: 'p:design', build: 'p:build', explore: '', ...change });

/** A code chat with a lead and a builder model, each scripted. */
function chat({ lead = [delegate()], builder = [writeNew], orchestrator = roles(), ...deps }: ChatOptions = {}) {
  const workspace = mkdtempSync(join(tmpdir(), 'orchestrator-'));
  const models = { 'p:design': new Scripted(lead), 'p:build': new Scripted(builder) };
  const variants: (string | undefined)[] = [];
  let current = orchestrator;
  const service = new AgentService({
    resolveModel: (id, variant) => {
      variants.push(variant);

      return models[id as keyof typeof models];
    },
    orchestrator: () => current,
    tools: () => gitTools(),
    ...deps
  });
  const options: RunOptions = { threadId: 'T', workspace, model: 'p:design', mode: 'code', permission: 'auto', isOrchestrated: true };
  const events: AgentEvent[] = [];
  const emit = (event: AgentEvent) => void events.push(event);

  return {
    service,
    models,
    events,
    variants,
    options,
    emit,
    workspace,
    send: (change: Partial<RunOptions> = {}) => service.send({ ...options, ...change }, 'go', emit),
    change: (next: Orchestrator) => (current = next),
    hasWritten: () => existsSync(join(workspace, 'new.txt')),
    result: (id: string) => JSON.stringify(events.find((event) => event.type === 'tool_end' && event.id === id))
  };
}

type ChatOptions = Omit<AgentDeps, 'orchestrator'> & { lead?: Chunk[]; builder?: Chunk[]; orchestrator?: Orchestrator };

test('the lead runs on Design and the builder edits on Build, both at their default settings', async () => {
  const run = chat();
  await run.send();
  assert.equal(run.hasWritten(), true);
  assert.ok(run.models['p:build'].seen.length, 'the Build model did the edit');
  assert.deepEqual(run.variants, ['', '']);
  assert.ok(run.models['p:design'].seen[0].includes('You lead this chat'), 'the lead is told how to delegate');
});

test('the builder reads, edits and runs commands, and can neither change git, delegate nor ask', async () => {
  const run = chat();
  await run.send();
  const offered = run.models['p:build'].offered[0];
  for (const name of ['read_file', 'write_file', 'edit_file', 'git_diff']) {
    assert.ok(offered.includes(name), `${name}: ${offered.join(',')}`);
  }

  for (const name of ['task', 'git_commit', 'git_add', 'ask_user', 'exit_plan', 'grep', 'glob']) {
    assert.ok(!offered.includes(name), `${name}: ${offered.join(',')}`);
  }
});

test('no builder is offered unless Orchestrator is on with a Build model of its own, in an ordinary code chat', async () => {
  const cases: [string, Partial<Orchestrator>, Partial<RunOptions>][] = [
    ['Build is the same as Design', { build: '' }, {}],
    ['Build names the Design model', { build: 'p:design' }, {}],
    ['the run is not orchestrated', {}, { isOrchestrated: false }],
    ['a work chat', {}, { mode: 'work', isOrchestrated: false }],
    ['a chat with a role', {}, { role: { id: 'expert', prompt: 'You review.', tools: ['read_file', 'task'] } }]
  ];
  for (const [name, change, options] of cases) {
    const run = chat({ orchestrator: roles(change) });
    await run.send(options);
    assert.equal(run.hasWritten(), false, name);
    assert.equal(run.models['p:build'].seen.length, 0, name);
    assert.ok(!run.models['p:design'].seen[0].includes('You lead this chat'), name);
  }
});

test('in plan mode the builder cannot change a file', async () => {
  const run = chat({ isPlanning: () => true });
  await run.send();
  assert.equal(run.hasWritten(), false);
  assert.match(run.result('w1'), /Plan mode is on/);
});

test('where the chat asks, the builder asks too, and writes once approved', async () => {
  const run = chat();
  await run.send({ permission: 'ask' });
  assert.equal(run.hasWritten(), false);
  assert.ok(run.events.some((event) => event.type === 'interrupt'));
  await run.service.resume({ ...run.options, permission: 'ask' }, [{ type: 'approve' }], run.emit);
  assert.equal(run.hasWritten(), true);
});

test('turning Orchestrator off while the builder waits for approval refuses the call instead of failing the run', async () => {
  const run = chat();
  await run.send({ permission: 'ask' });
  run.change(ORCHESTRATOR_OFF);
  await run.service.resume({ ...run.options, permission: 'ask', isOrchestrated: false }, [{ type: 'approve' }], run.emit);
  assert.equal(run.hasWritten(), false);
  assert.match(run.result('t1'), /Orchestrator was turned off/);
  assert.ok(!run.events.some((event) => event.type === 'error'), JSON.stringify(run.events.filter((event) => event.type === 'error')));
});

test('a Build model that cannot be created leaves the builder on Design, and the chat is told once', async () => {
  const design = new Scripted([delegate(), writeNew]);
  const run = chat({
    resolveModel: (id) => {
      if (id === 'p:build') {
        throw new Error('no key');
      }

      return design;
    }
  });
  await run.send();
  await run.send();
  assert.equal(run.hasWritten(), true);
  const notices = run.events.filter((event) => event.type === 'build_fallback');
  assert.deepEqual(notices, [{ type: 'build_fallback', model: 'p:build', fallback: 'p:design' }]);
});

test('changing a role model builds a new agent', async () => {
  const run = chat({ lead: [], orchestrator: roles({ build: '' }) });
  await run.send();
  run.change(roles());
  await run.send();
  assert.equal(run.variants.length, 3, 'the lead was made again, with the Build model this time');
});

const cipher: Cipher = {
  available: () => true,
  encrypt: (secret) => Buffer.from(secret).toString('base64'),
  decrypt: (encrypted) => Buffer.from(encrypted, 'base64').toString()
};
const providersMeta = () => createBuiltinProviders().map((provider) => provider.meta);

function settings(dir = mkdtempSync(join(tmpdir(), 'orchestrator-settings-'))) {
  const appSettings = new Settings(dir, cipher, undefined, providersMeta);
  appSettings.setKey('ollama', 'x');
  appSettings.setProviderModels('ollama', [{ id: 'big', variants: ['low', 'high'] }, { id: 'mid' }, { id: 'small' }]);
  appSettings.update({ activeModel: 'ollama:big' });

  return { appSettings, dir };
}

test('Orchestrator ships off, and turning it on starts Design as the current model', () => {
  const { appSettings } = settings();
  assert.deepEqual(appSettings.public().orchestrator, ORCHESTRATOR_OFF);
  appSettings.update({ orchestrator: { isOn: true } });
  assert.deepEqual(appSettings.public().orchestrator, { isOn: true, design: 'ollama:big', build: '', explore: '' });
});

test('unknown models are ignored, an empty one clears Build, and Design cannot be emptied', () => {
  const { appSettings } = settings();
  appSettings.update({ orchestrator: { isOn: true, build: 'ollama:mid', explore: 'ollama:nope' } });
  assert.equal(appSettings.orchestrator.build, 'ollama:mid');
  assert.equal(appSettings.orchestrator.explore, '');
  appSettings.update({ orchestrator: { build: '', design: '' } });
  assert.equal(appSettings.orchestrator.build, '');
  assert.equal(appSettings.orchestrator.design, 'ollama:big');
});

test('picking a single model, with or without a variant, turns it off and keeps the choices, also across a restart', () => {
  const { appSettings, dir } = settings();
  appSettings.update({ orchestrator: { isOn: true, build: 'ollama:mid' } });
  appSettings.update({ activeModel: 'ollama:small' });
  assert.deepEqual(appSettings.orchestrator, { isOn: false, design: 'ollama:big', build: 'ollama:mid', explore: '' });
  appSettings.update({ orchestrator: { isOn: true } });
  appSettings.selectModelVariant('ollama:big', 'high');
  assert.equal(appSettings.orchestrator.isOn, false);
  assert.equal(new Settings(dir, cipher, undefined, providersMeta).orchestrator.build, 'ollama:mid');
});

test('a removed model leaves its role: Build back to Design, Design back to the single model', () => {
  const { appSettings } = settings();
  appSettings.update({ orchestrator: { isOn: true, design: 'ollama:mid', build: 'ollama:small' } });
  appSettings.setProviderModels('ollama', [{ id: 'big' }]);
  assert.deepEqual(appSettings.orchestrator, { isOn: true, design: 'ollama:big', build: '', explore: '' });
});

test('a settings file from before, or with fields missing, loads', () => {
  const { dir } = settings();
  const file = join(dir, 'settings.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  delete saved.orchestrator;
  writeFileSync(file, JSON.stringify(saved));
  assert.deepEqual(new Settings(dir, cipher, undefined, providersMeta).orchestrator, ORCHESTRATOR_OFF);
  writeFileSync(file, JSON.stringify({ ...saved, orchestrator: { isOn: true } }));
  assert.equal(new Settings(dir, cipher, undefined, providersMeta).orchestrator.build, '');
});

test('only code chats run on the Design model', () => {
  const current = { activeModel: 'p:single', orchestrator: roles() };
  assert.equal(chatModelOf(current, 'code'), 'p:design');
  assert.equal(chatModelOf(current, 'work'), 'p:single');
  assert.equal(chatModelOf({ ...current, orchestrator: ORCHESTRATOR_OFF }, 'code'), 'p:single');
});
