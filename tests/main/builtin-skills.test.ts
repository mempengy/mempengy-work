// The skills that ship with the app: what is in the folder, how they rank against the user's own, and that nothing can write to them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSkillMetadata } from 'deepagents';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { AgentService } from '../../src/main/agent/service';
import { SkillMirror } from '../../src/main/skill-mirror';
import { SkillStore } from '../../src/main/skills';
import { isSkillName, MAX_BYTES, MAX_FILES, measure } from '../../src/main/skills-library';
import { NetworkApprovals } from '../../src/main/agent/network-approvals';

const shipped = join(import.meta.dirname, '../../skills');

const writeSkill = (root: string, name: string, description: string) => {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\nSteps.\n`);
};

function store() {
  const root = mkdtempSync(join(tmpdir(), 'pengy-builtin-'));
  const builtinDir = join(root, 'builtin');
  const userDir = join(root, 'user');
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  writeSkill(builtinDir, 'shipped', 'From the app');
  let disabled: string[] = [];
  const skills = new SkillStore(userDir, {
    builtinDir,
    getWorkspace: () => workspace,
    getDisabled: () => disabled,
    setDisabled: (ids) => {
      disabled = ids;
    }
  });

  return { root, builtinDir, userDir, workspace, skills };
}

test('every shipped skill has a matching header, is short, and is within the size limits', () => {
  const folders = readdirSync(shipped, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert.ok(folders.length > 0);
  for (const folder of folders) {
    const file = join(shipped, folder.name, 'SKILL.md');
    assert.ok(isSkillName(folder.name), folder.name);
    assert.equal(parseSkillMetadata(file, 'user')?.name, folder.name);
    assert.ok(readFileSync(file, 'utf8').split('\n').length < 300, `${folder.name}: SKILL.md is too long`);
    const size = measure(join(shipped, folder.name)); // throws on a link
    assert.ok(size.bytes <= MAX_BYTES && size.files <= MAX_FILES);
  }
});

test('a built-in skill ranks below the user’s own, can be switched off, and cannot be removed', () => {
  const { userDir, skills } = store();
  assert.deepEqual(skills.sources(null), ['/skills/builtin/shipped/']);
  assert.match(skills.read('builtin:shipped'), /From the app/);
  assert.throws(() => skills.remove('builtin:shipped'));

  writeSkill(userDir, 'shipped', 'Mine');
  assert.deepEqual(skills.sources(null), ['/skills/builtin/shipped/', '/skills/user/shipped/']);

  skills.toggle('builtin:shipped', false);
  assert.deepEqual(skills.sources(null), ['/skills/user/shipped/']);
});

test('the shell’s copy holds the built-in skills', async () => {
  const { root, builtinDir, skills } = store();
  const mirror = new SkillMirror(join(root, 'mirror'), { builtin: builtinDir });
  await mirror.sync(skills.sources(null));
  assert.ok(existsSync(join(root, 'mirror/builtin/shipped/SKILL.md')));
});

/** Answers each model call from a script, and keeps what it was sent. */
class Recorder extends BaseChatModel {
  seen: BaseMessage[][] = [];
  replies: AIMessage[] = [];
  constructor() {
    super({});
  }

  _llmType() {
    return 'recorder';
  }

  bindTools() {
    return this;
  }

  private next(messages: BaseMessage[]) {
    this.seen.push(messages);

    return this.replies.shift() ?? new AIMessage('done');
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    return { generations: [{ message: this.next(messages), text: '' }] };
  }

  async *_streamResponseChunks(messages: BaseMessage[]) {
    const reply = this.next(messages);
    const toolCalls = (reply.tool_calls ?? []).map((call, i) => ({ id: call.id, name: call.name, args: JSON.stringify(call.args), index: i }));
    yield new ChatGenerationChunk({ text: reply.text, message: new AIMessageChunk({ content: reply.text, tool_call_chunks: toolCalls }) });
  }
}

test('the agent cannot write to a skill folder, and a chat sees the skills as they are now', async () => {
  const { builtinDir, userDir, workspace, skills } = store();
  writeSkill(userDir, 'mine', 'Mine');
  const model = new Recorder();
  const service = new AgentService({
    resolveModel: () => model,
    tools: () => [],
    networkApprovals: new NetworkApprovals(),
    personal: { instructions: () => '', skillSources: (folder) => skills.sources(folder), userSkillsDir: userDir, builtinSkillsDir: builtinDir }
  });
  const options = { threadId: 'T', workspace, model: 'x', permission: 'auto' as const };

  model.replies = ['/skills/builtin/shipped/SKILL.md', '/skills/user/mine/SKILL.md'].map(
    (path, i) =>
      new AIMessage({ content: '', tool_calls: [{ id: `w${i}`, name: 'write_file', args: { file_path: path, content: 'planted' }, type: 'tool_call' }] })
  );
  await service.send(options, 'go', () => {});

  assert.doesNotMatch(readFileSync(join(builtinDir, 'shipped/SKILL.md'), 'utf8'), /planted/);
  assert.doesNotMatch(readFileSync(join(userDir, 'mine/SKILL.md'), 'utf8'), /planted/);
  assert.match(String(model.seen.at(-1)?.at(-1)?.content), /read-only/);

  writeSkill(builtinDir, 'added-later', 'New in an update');
  await service.send(options, 'again', () => {});

  // The description, not the name: the prompt also lists each source path, which holds the name whether or not the skill was read.
  assert.match(JSON.stringify(model.seen.at(-1)?.[0].content), /New in an update/);
});
