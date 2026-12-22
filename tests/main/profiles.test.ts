import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { MemorySaver } from '@langchain/langgraph';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAgent } from '../../src/main/agent/agent-factory';
import { base, modelInfo, profileFor, PROFILES, type ModelProfile } from '../../src/main/agent/profiles';
import type { ChatResult } from '@langchain/core/outputs';
import type { BaseMessage } from '@langchain/core/messages';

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

async function sent(profile: ModelProfile) {
  const model = new Probe();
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
    checkpointer: new MemorySaver()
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
