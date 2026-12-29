// The framework repeats a chat's whole history in its updates whenever a step before the model changes the state, which reading the
// skills does on every turn. Each finished call must still be reported once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { tool } from 'langchain';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { AgentService } from '@mempengy/core/agent/service';
import { openTestDb } from '../support/db-fixture';
import type { AgentEvent, PermissionMode } from '@mempengy/shared/events';
import { saverOn, addChats, forkState, rewindState } from '../support/stores';

/** Calls a tool, then answers, and so on: one call each turn. */
class CallThenAnswer extends BaseChatModel {
  constructor(private counter: { calls: number }) {
    super({});
  }

  _llmType() {
    return 'call-then-answer';
  }

  bindTools() {
    return this as never;
  }

  async _generate(): Promise<never> {
    throw new Error('streams only');
  }

  async *_streamResponseChunks(): AsyncGenerator<ChatGenerationChunk> {
    const callIndex = this.counter.calls++;
    const message =
      callIndex % 2 === 0
        ? new AIMessageChunk({ content: '', tool_call_chunks: [{ id: `call-${callIndex}`, name: 'peek', args: '{}', index: 0 }] })
        : new AIMessageChunk({ content: 'done' });
    yield new ChatGenerationChunk({ text: '', message });
  }
}

/** A chat with a skill. `restart` makes a new service on the same saved state, as opening the app again does. */
async function chatWithSkill(permission: PermissionMode = 'auto') {
  const userSkillsDir = mkdtempSync(join(tmpdir(), 'repeat-skills-'));
  mkdirSync(join(userSkillsDir, 'greet'));
  writeFileSync(join(userSkillsDir, 'greet', 'SKILL.md'), '---\nname: greet\ndescription: Says hello.\n---\nSay hello.\n');
  const appDb = openTestDb().appDb;
  await addChats(appDb, 'T');
  const checkpointer = saverOn(appDb);
  const counter = { calls: 0 };
  const peek = tool(async () => 'seen', { name: 'peek', description: 'Looks.', schema: z.object({}) });
  const options = { threadId: 'T', workspace: mkdtempSync(join(tmpdir(), 'repeat-')), model: 'x', permission, mode: 'work' as const };
  const start = () =>
    new AgentService({
      checkpointer,
      resolveModel: () => new CallThenAnswer(counter) as never,
      // A connector's tool, so that `ask` mode stops for approval.
      externalTools: async () => [peek],
      personal: { instructions: () => '', skillSources: () => ['/skills/user/'], userSkillsDir }
    });
  let service = start();
  const collect = async (run: (emit: (event: AgentEvent) => void) => Promise<unknown>) => {
    const events: AgentEvent[] = [];
    await run((event) => events.push(event));

    return {
      started: events.flatMap((event) => (event.type === 'tool_start' ? [event.call.id] : [])),
      ended: events.flatMap((event) => (event.type === 'tool_end' ? [event.id] : [])),
      errors: events.filter((event) => event.type === 'error')
    };
  };

  return {
    appDb,
    options,
    service: () => service,
    restart: () => {
      service = start();
    },
    send: (threadId = 'T') => collect((emit) => service.send({ ...options, threadId }, 'go', emit)),
    approve: () => collect((emit) => service.resume(options, [{ type: 'approve' }], emit))
  };
}

const once = (id: string) => ({ started: [id], ended: [id], errors: [] });

test('a finished call is reported once, however many turns follow', async () => {
  const chat = await chatWithSkill();
  assert.deepEqual(await chat.send(), once('call-0'));
  assert.deepEqual(await chat.send(), once('call-2'));
  assert.deepEqual(await chat.send(), once('call-4'));
});

test('calls from before a restart are not reported again', async () => {
  const chat = await chatWithSkill();
  await chat.send();
  chat.restart();
  assert.deepEqual(await chat.send(), once('call-2'));
});

test('a copied chat does not report the calls it was copied with', async () => {
  const chat = await chatWithSkill();
  await chat.send();
  const copy = await forkState(chat.appDb, 'T');
  assert.deepEqual(await chat.send(copy), once('call-2'));
});

test('after a rewind only new calls are reported', async () => {
  const chat = await chatWithSkill();
  await chat.send();
  const checkpoint = await chat.service().latestCheckpointId('T');
  await chat.send();
  await rewindState(chat.appDb, 'T', checkpoint);
  chat.service().forget('T');
  assert.deepEqual(await chat.send(), once('call-4'));
});

for (const isRestarted of [false, true]) {
  test(`a call approved ${isRestarted ? 'after a restart' : 'in the same session'} reports its result once`, async () => {
    const chat = await chatWithSkill('ask');
    const asked = await chat.send();
    if (isRestarted) {
      chat.restart();
    }

    const approved = await chat.approve();
    const askedAgain = await chat.send();
    const approvedAgain = await chat.approve();
    assert.deepEqual(
      [asked, approved, askedAgain, approvedAgain].map((turn) => turn.ended),
      [[], ['call-0'], [], ['call-2']]
    );
  });
}

test('a call left without a result is closed on the next turn, once', async () => {
  const chat = await chatWithSkill('ask');
  await chat.send();
  const next = await chat.send();
  assert.deepEqual(next.ended, ['call-0']);
});
