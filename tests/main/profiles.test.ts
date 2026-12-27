import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { tool } from 'langchain';
import { MemorySaver } from '@langchain/langgraph';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAgent } from '../../src/main/agent/agent-factory';
import { base, modelInfo, profileFor, PROFILES, type ModelProfile } from '../../src/main/agent/profiles';
import type { ChatResult } from '@langchain/core/outputs';
import type { BaseMessage } from '@langchain/core/messages';
import type { AgentBlueprint } from '../../src/main/agent/agent-factory';
import { renderCodeGuidance } from '../../src/main/agent/prompts';
import { z } from 'zod';

const EXPECTED: [string, string, number?][] = [
  ['anthropic:claude-sonnet-5-5', 'claude'],
  ['anthropic:claude-opus-5-5', 'claude'],
  ['anthropic:claude-fable-5-2', 'claude'],
  ['anthropic:claude-haiku-5-5', 'claude-small'],
  ['openrouter:anthropic/claude-haiku-5.5', 'claude-small'],
  ['openai:gpt-5.3-codex', 'gpt'],
  ['openai:o3-mini', 'gpt'],
  ['google:gemini-2.5-pro', 'gemini'],
  ['opencode-go:glm-5.3', 'open'],
  ['opencode-go:deepseek-v4-pro', 'open'],
  ['ollama:qwen3:8b', 'local'],
  ['custom-1:my-model', 'local', 32_000],
  ['opencode:big-pickle', 'base'],
  ['openai:gpt-4o', 'base']
];

test('each model gets the expected profile', () => {
  for (const [id, profile, window = 200_000] of EXPECTED) {
    assert.equal(profileFor(modelInfo(id, window)).id, profile, id);
  }
});

test('no two name-based profiles claim the same model, so only `local` depends on its place in the list', () => {
  const byName = PROFILES.filter((profile) => profile.id !== 'local');
  for (const [id] of EXPECTED) {
    assert.ok(byName.filter((profile) => profile.appliesTo(modelInfo(id, 200_000))).length <= 1, id);
  }
});

/** Answers at once, keeping what it was sent and offered. */
class Probe extends BaseChatModel {
  seen: { system: string; tools: string[] } = { system: '', tools: [] };
  constructor() {
    super({});
  }

  _llmType() {
    return 'probe';
  }

  bindTools(tools: { name?: string }[]) {
    this.seen.tools = tools.map((tool) => tool.name ?? '?');

    return this;
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.seen.system = JSON.stringify(messages[0].content);

    return { generations: [{ message: new AIMessage('ok'), text: 'ok' }] };
  }

  async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    this.seen.system = JSON.stringify(messages[0].content);
    yield new ChatGenerationChunk({ text: 'ok', message: new AIMessageChunk('ok') });
  }
}

const fakeTool = (name: string) => tool(async () => 'ok', { name, description: name, schema: z.object({}) });

async function sent(profile: ModelProfile, overrides: Partial<AgentBlueprint> = {}, model = new Probe()) {
  const { agent } = buildAgent({
    workspace: mkdtempSync(join(tmpdir(), 'profile-')),
    model,
    profile,
    permission: 'auto',
    mode: 'code',
    sandbox: { enabled: true, network: false },
    contextLimit: 200_000,
    tools: [],
    externalTools: [],
    instructions: '',
    skillSources: [],
    checkpointer: new MemorySaver(),
    ...overrides
  });
  await agent.invoke({ messages: [{ role: 'user', content: 'hi' }] }, { configurable: { thread_id: 'T' } });

  return model.seen;
}

test("a profile's prompt suffix and excluded tools reach the model; `base` changes neither", async () => {
  const plain = await sent(base);
  assert.ok(!plain.system.includes('PROFILE-SUFFIX'));
  assert.ok(plain.tools.includes('write_file'));
  const tuned = await sent({ ...base, settings: { promptSuffix: 'PROFILE-SUFFIX', excludedTools: ['write_file'] } });
  assert.ok(tuned.system.includes('PROFILE-SUFFIX'));
  assert.deepEqual(
    tuned.tools,
    plain.tools.filter((tool) => tool !== 'write_file')
  );
});

test('capability guidance matches the tools and helpers in the provider request', async () => {
  const navigation = [fakeTool('lsp_symbols'), fakeTool('lsp_definition'), fakeTool('lsp_references')];
  const ordinary = await sent(base, { tools: navigation });
  assert.ok(ordinary.system.includes('lsp_symbols:'));
  assert.ok(ordinary.system.includes('lsp_definition:'));
  assert.ok(ordinary.system.includes('lsp_references:'));
  assert.ok(ordinary.system.includes('Use the explorer'));
  assert.ok(!ordinary.system.includes('the builder'));

  const excluded = await sent({ ...base, settings: { ...base.settings, excludedTools: ['lsp_references'] } }, { tools: navigation });
  assert.ok(!excluded.tools.includes('lsp_references'));
  assert.ok(!excluded.system.includes('lsp_references:'));
  assert.ok(excluded.system.includes('lsp_definition:'));

  const restricted = await sent(base, {
    tools: navigation,
    role: { id: 'reader', prompt: 'Read only.', tools: ['read_file', 'lsp_symbols'] }
  });
  assert.ok(restricted.tools.includes('lsp_symbols'));
  assert.ok(!restricted.tools.includes('lsp_definition'));
  assert.ok(!restricted.system.includes('lsp_definition:'));
  assert.ok(!restricted.system.includes('Use the explorer'));

  const noVision = await sent(base, {
    images: { vision: false, inToolResults: false },
    tools: [...navigation, fakeTool('computer_click')]
  });
  assert.ok(!noVision.tools.includes('computer_click'));
  assert.ok(!noVision.system.includes('computer_click'));
  assert.ok(noVision.system.includes('lsp_symbols:'));

  const builder = await sent(base, { hasBuilder: true, tools: navigation });
  assert.ok(builder.tools.includes('task'));
  assert.ok(builder.system.includes('task (builder):'));
  assert.ok(builder.system.includes('task (reviewer):'));
});

test('capability renderer is stable and omits unavailable helpers and tools', () => {
  const text = renderCodeGuidance(['task', 'lsp_references', 'lsp_symbols', 'search', 'lsp_references'], ['explorer']);
  assert.equal((text.match(/lsp_references:/g) ?? []).length, 1);
  assert.ok(text.indexOf('lsp_references:') < text.indexOf('lsp_symbols:'));
  assert.ok(text.includes('task (explorer):'));
  assert.ok(!text.includes('task (builder):'));
  assert.ok(!text.includes('lsp_definition:'));
});

test('Work keeps its prompt and tools outside Code capability guidance', async () => {
  const work = await sent(base, { mode: 'work' });
  assert.ok(!work.system.includes('<code-capability-guidance>'));
  assert.ok(work.tools.includes('write_file'));
});
