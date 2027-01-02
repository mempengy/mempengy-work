// A step is saved before the next one begins, in a chat's own graph and in a helper's: what a run did is never ahead of what is kept of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { tool } from 'langchain';
import { z } from 'zod';
import { InMemoryCheckpointer } from '@mempengy/core/agent/checkpoints/checkpointer';
import { AgentService } from '@mempengy/core/agent/service';

/** Holds back the saves of one graph's steps once it is told to, as slow data would. */
class HeldSaves extends InMemoryCheckpointer {
  isHolding = false;
  private open = () => {};
  private readonly gate = new Promise<void>((resolve) => (this.open = resolve));

  constructor(private readonly isHeld: (namespace: string) => boolean) {
    super();
  }

  letThrough() {
    this.open();
  }

  override async put(...args: Parameters<InMemoryCheckpointer['put']>) {
    if (this.isHolding && this.isHeld((args[0].configurable?.checkpoint_ns ?? '') as string)) {
      await this.gate;
    }

    return super.put(...args);
  }
}

/** Calls the tool its place in the script names, then answers. */
class Scripted extends BaseChatModel {
  constructor(private readonly next: (messages: BaseMessage[]) => { name: string; args: object } | null) {
    super({});
  }

  _llmType() {
    return 'scripted';
  }

  bindTools() {
    return this;
  }

  async _generate(): Promise<ChatResult> {
    return { generations: [{ message: new AIMessageChunk({ content: 'ok' }), text: 'ok' }] };
  }

  async *_streamResponseChunks(messages: BaseMessage[]) {
    const call = this.next(messages);
    const message = call
      ? new AIMessageChunk({ content: '', tool_call_chunks: [{ id: `call-${call.name}`, name: call.name, args: JSON.stringify(call.args), index: 0 }] })
      : new AIMessageChunk({ content: 'done' });
    yield new ChatGenerationChunk({ text: message.text, message });
  }
}

/** Runs a chat whose saves are held from the model call that asks for `mark`, and says whether `mark` ran meanwhile. */
async function runHeld(isHeld: (namespace: string) => boolean, script: (saver: HeldSaves, messages: BaseMessage[]) => { name: string; args: object } | null) {
  let isMarked = false;
  const mark = tool(
    async () => {
      isMarked = true;

      return 'marked';
    },
    { name: 'mark', description: 'Marks.', schema: z.object({}) }
  );
  const saver = new HeldSaves(isHeld);
  const service = new AgentService({ resolveModel: () => new Scripted((messages) => script(saver, messages)), tools: () => [mark], checkpointer: saver });
  const workspace = mkdtempSync(join(tmpdir(), 'pengy-durable-'));
  const run = service.send({ threadId: 'T', workspace, model: 'x', permission: 'auto', mode: 'code' }, 'go', () => {});
  await sleep(500);
  const ranWhileHeld = isMarked;
  saver.letThrough();
  await run;

  return { ranWhileHeld, isMarked };
}

const askedToMark = (messages: BaseMessage[]) => messages.some((message) => message.getType() === 'tool');

test('a step whose save is held up holds up the next step', async () => {
  const result = await runHeld(
    () => true,
    (saver, messages) => {
      if (askedToMark(messages)) {
        return null;
      }

      saver.isHolding = true;

      return { name: 'mark', args: {} };
    }
  );
  assert.deepEqual(result, { ranWhileHeld: false, isMarked: true });
});

test("a helper's steps wait for their saves in the same way", async () => {
  const result = await runHeld(
    (namespace) => namespace !== '',
    (saver, messages) => {
      if (askedToMark(messages)) {
        return null;
      }

      // The helper starts from the description it was given.
      if (!messages.some((message) => message.getType() === 'human' && message.text === 'help with this')) {
        return { name: 'task', args: { description: 'help with this', subagent_type: 'general-purpose' } };
      }

      saver.isHolding = true;

      return { name: 'mark', args: {} };
    }
  );
  assert.deepEqual(result, { ranWhileHeld: false, isMarked: true });
});
