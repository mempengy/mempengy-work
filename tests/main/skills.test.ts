import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { AgentService } from '@mempengy/core/agent/service';
import { SkillStore } from '@mempengy/core/skills';

const makeTempDir = () => mkdtempSync(join(tmpdir(), 'pengy-skills-'));
const skill = (dir: string, name: string) => {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Steps for ${name}\n---\n\nDo it.\n`);
};

function setup() {
  const [user, firstDir, secondDir] = [makeTempDir(), makeTempDir(), makeTempDir()];
  skill(user, 'mine');
  skill(join(firstDir, '.pengy/skills'), 'only-a');
  skill(join(secondDir, '.pengy/skills'), 'only-b');
  const open = { folder: firstDir as string | null };
  const store = new SkillStore(user, { getWorkspace: () => open.folder, getDisabled: () => [], setDisabled: () => {} });

  return { store, open, a: firstDir, b: secondDir };
}

test("skills are listed for the folder asked about, and for the open project's when none is given", () => {
  const { store, a, b } = setup();
  assert.deepEqual(
    store.list().map((skillEntry) => skillEntry.name),
    ['only-a', 'mine']
  );
  assert.deepEqual(
    store.list(b).map((skillEntry) => skillEntry.name),
    ['only-b', 'mine']
  );
  assert.deepEqual(
    store.list(null).map((skillEntry) => skillEntry.name),
    ['mine']
  );
  assert.deepEqual(store.sources(a), ['/skills/user/mine/', '/.pengy/skills/only-a/']);
});

test("a run has the skills of its own chat's folder, whichever project is open", async () => {
  const { store, open, a, b } = setup();
  const prompts: string[] = [];

  class Spy extends BaseChatModel {
    _llmType() {
      return 'spy';
    }

    override bindTools() {
      return this as never;
    }

    async _generate(): Promise<never> {
      throw new Error('streams only');
    }

    override async *_streamResponseChunks(messages: { content: unknown }[]): AsyncGenerator<ChatGenerationChunk> {
      prompts.push(JSON.stringify(messages[0]?.content));
      yield new ChatGenerationChunk({ text: 'ok', message: new AIMessageChunk('ok') });
    }
  }

  const svc = new AgentService({
    resolveModel: () => new Spy({}) as never,
    personal: { instructions: () => '', skillSources: (workspacePath) => store.sources(workspacePath), userSkillsDir: store.userDir }
  });
  const send = (threadId: string, workspace: string) => svc.send({ threadId, workspace, model: 'x', permission: 'auto' }, 'hi', () => {});
  await send('B', b); // while A is the open project
  open.folder = null;
  await send('A', a);
  assert.match(prompts[0], /only-b/);
  assert.doesNotMatch(prompts[0], /only-a/);
  assert.match(prompts[1], /only-a/);
  assert.doesNotMatch(prompts[1], /only-b/);
});
