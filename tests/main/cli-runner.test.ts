import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AIMessage } from '@langchain/core/messages';
import { BaseChatModel, type BaseChatModelCallOptions } from '@langchain/core/language_models/chat_models';
import type { ChatResult } from '@langchain/core/outputs';
import type { AgentEvent } from '@mempengy/shared/events';
import { mainFeatures } from '@mempengy/features/main';
import { runHeadless } from '@mempengy/core/headless/runner';

class ScriptedModel extends BaseChatModel {
  constructor(private readonly reply: (signal?: AbortSignal) => Promise<ChatResult>) {
    super({});
  }

  _llmType(): string {
    return 'scripted';
  }

  bindTools() {
    return this;
  }

  async _generate(_messages: unknown[], options: BaseChatModelCallOptions): Promise<ChatResult> {
    return this.reply(options.signal);
  }
}

test('runHeadless completes a task with default sandbox off and unlimited budget', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'mempengy-headless-test-'));
  try {
    const events: AgentEvent[] = [];
    const model = new ScriptedModel(async () => ({
      generations: [
        {
          text: 'Task finished.',
          message: new AIMessage({
            content: 'Task finished.',
            usage_metadata: { input_tokens: 120, output_tokens: 15, total_tokens: 135 }
          })
        }
      ]
    }));

    const result = await runHeadless({
      mainFeatures,
      workspace,
      prompt: 'Say hello',
      model: 'openai:gpt-5',
      resolveModel: () => model,
      onEvent: (event) => events.push(event)
    });

    assert.equal(result.schemaVersion, 1);
    assert.equal(result.ended, 'done');
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.sandbox, { enabled: false, network: false });
    assert.equal(result.mode, 'code');
    assert.equal(result.permission, 'auto');
    assert.equal(result.response, 'Task finished.');
    assert.equal(result.usage.total.calls, 1);
    assert.equal(result.usage.total.input, 120);
    assert.equal(result.usage.total.output, 15);
    assert.equal(
      events.some((event) => event.type === 'run_start'),
      true
    );
    assert.equal(
      events.some((event) => event.type === 'run_end' && event.reason === 'done'),
      true
    );
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('runHeadless settles cleanly on timeout with exit code 124', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'mempengy-headless-timeout-'));
  try {
    const model = new ScriptedModel(
      (signal) =>
        new Promise((_resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('never')), 10_000);
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(new Error('aborted'));
            },
            { once: true }
          );
        })
    );

    const result = await runHeadless({
      mainFeatures,
      workspace,
      prompt: 'Hang forever',
      model: 'openai:gpt-5',
      resolveModel: () => model,
      timeoutMs: 150,
      shutdownGraceMs: 2_000
    });

    assert.equal(result.ended, 'timeout');
    assert.equal(result.exitCode, 124);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
