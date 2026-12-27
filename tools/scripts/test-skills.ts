// Run: npx tsx tools/scripts/test-skills.ts  — skills, instructions, and what the agent is actually given.
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '@mempengy/core/agent/service';
import { SkillStore } from '@mempengy/core/skills';
import { instructionBlock, readProject, saveProject } from '@mempengy/core/instructions';
import type { AgentEvent } from '@mempengy/shared/events';

let bad = 0;
const ok = (isPassing: boolean, label: string) => {
  console.log((isPassing ? 'ok   ' : 'FAIL ') + label);

  return isPassing || bad++;
};

const fails = (action: () => unknown) => {
  try {
    action();

    return false;
  } catch {
    return true;
  }
};

const root = mkdtempSync(join(tmpdir(), 'skills-'));
const ws = join(root, 'ws');
mkdirSync(ws);
const user = join(root, 'userskills');
let disabled: string[] = [];
const store = new SkillStore(user, { getWorkspace: () => ws, getDisabled: () => disabled, setDisabled: (names) => (disabled = names) });

// --- store ---
ok(store.list().length === 0, 'starts empty');
let skills = store.create('weekly-report', 'Use when the user asks for a weekly status report', '# Weekly report\n\nAlways list wins first.');
ok(skills.length === 1 && skills[0].enabled && skills[0].source === 'user' && skills[0].name === 'weekly-report', 'create a user skill');
ok(
  fails(() => store.create('Bad Name', 'x', '')),
  'bad name refused'
);
ok(
  fails(() => store.create('weekly-report', 'x', '')),
  'duplicate refused'
);
ok(
  fails(() => store.create('empty-desc', '  ', '')),
  'description required'
);
skills = store.create('tricky', 'Handles "quotes": colons, and #hashes', 'body');
ok(skills.find((skill) => skill.dir === 'tricky')?.description === 'Handles "quotes": colons, and #hashes', 'awkward description survives YAML');
skills = store.create('team-style', 'Use for this folder only', 'Project rules', 'project');
ok(
  skills.find((skill) => skill.source === 'project')?.dir === 'team-style' && existsSync(join(ws, '.pengy/skills/team-style/SKILL.md')),
  'create a project skill inside the folder'
);
ok(store.sources(ws).join() === '/skills/user/tricky/,/skills/user/weekly-report/,/.pengy/skills/team-style/', 'sources: user first, project last');
skills = store.toggle('user:tricky', false);
ok(
  skills.find((skill) => skill.dir === 'tricky')?.enabled === false && !store.sources(ws).some((source) => source.includes('tricky')),
  'disabled skill is left out'
);
store.toggle('user:tricky', true);
ok(store.read('user:weekly-report').includes('Always list wins first'), 'read SKILL.md');
ok(
  fails(() => store.read('user:../../etc')),
  'path tricks refused'
);

// import
const src = join(root, 'My Cool Skill');
mkdirSync(src);
writeFileSync(join(src, 'SKILL.md'), '---\nname: my-cool-skill\ndescription: Does cool things\n---\n# Cool\n');
writeFileSync(join(src, 'helper.py'), 'print(1)');
skills = store.importFolder(src);
ok(skills.some((skill) => skill.dir === 'my-cool-skill') && existsSync(join(user, 'my-cool-skill/helper.py')), 'import copies the folder and a safe name');
ok(
  fails(() => store.importFolder(src)),
  'importing the same skill twice refused'
);
const noMd = join(root, 'nomd');
mkdirSync(noMd);
ok(
  fails(() => store.importFolder(noMd)),
  'folder without SKILL.md refused'
);
const withLink = join(root, 'linky');
mkdirSync(withLink);
writeFileSync(join(withLink, 'SKILL.md'), '---\nname: linky\ndescription: d\n---\n');
symlinkSync('/etc/hosts', join(withLink, 'leak'));
ok(
  fails(() => store.importFolder(withLink)),
  'folder with a symlink refused'
);
mkdirSync(join(user, 'broken'));
writeFileSync(join(user, 'broken/SKILL.md'), 'no frontmatter');
ok(
  store.list().find((skill) => skill.dir === 'broken')?.error !== undefined && !store.sources(ws).some((source) => source.includes('broken')),
  'broken skill is listed with an error and not used'
);
skills = store.remove('user:my-cool-skill');
ok(!skills.some((skill) => skill.dir === 'my-cool-skill') && !existsSync(join(user, 'my-cool-skill')), 'remove');

// --- instructions ---
ok(readProject(ws)?.exists === false, 'no AGENTS.md yet');
saveProject(ws, 'Use British spelling.');
ok(readProject(ws)?.content === 'Use British spelling.\n', 'save and read AGENTS.md');
ok(
  fails(() => saveProject(ws, 'x'.repeat(20_001))),
  'oversized instructions refused'
);
ok(instructionBlock('', '') === '', 'no instructions: nothing added');
const blk = instructionBlock('Answer briefly.', 'Use British spelling.');
ok(blk.indexOf('Answer briefly.') < blk.indexOf('British') && /never override/.test(blk), 'global first, project second, project cannot override the request');

// --- what the agent really gets ---
const seen: string[] = [];
let step = 0;

class Spy extends BaseChatModel {
  _llmType() {
    return 's';
  }

  bindTools() {
    return this;
  }

  private reply(messages: BaseMessage[]) {
    const sys = messages
      .filter((message) => message._getType?.() === 'system' || ('role' in message && message.role === 'system'))
      .map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content)))
      .join('\n');
    seen.push(sys);
    const last = messages[messages.length - 1];
    if (step++ === 0) {
      return new AIMessage({ content: 'reading ', tool_calls: [{ id: 'r1', name: 'read_file', args: { file_path: '/skills/user/weekly-report/SKILL.md' } }] });
    }

    seen.push(`TOOL:${typeof last.content === 'string' ? last.content : JSON.stringify(last.content)}`);

    return new AIMessage({ content: 'done' });
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    const reply = this.reply(messages);

    return { generations: [{ message: reply, text: '' }] };
  }

  async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    const reply = this.reply(messages);
    yield new ChatGenerationChunk({
      text: String(reply.content),
      message: new AIMessageChunk({
        content: reply.content as string,
        tool_call_chunks: (reply.tool_calls ?? []).map((call, i) => ({
          name: call.name,
          args: JSON.stringify(call.args),
          id: call.id,
          index: i,
          type: 'tool_call_chunk' as const
        }))
      })
    });
  }
}

const svc = new AgentService({
  resolveModel: () => new Spy({}),
  spillDir: join(root, 'spill'),
  personal: { instructions: () => 'Answer briefly.', skillSources: (workspace) => store.sources(workspace), userSkillsDir: user }
});
const ev: AgentEvent[] = [];
await svc.send({ threadId: 'T', workspace: ws, model: 'x', permission: 'auto' }, 'write my report', (e) => ev.push(e));
const sys = seen[0] ?? '';
ok(sys.includes('Answer briefly.') && sys.includes('<user_instructions>'), 'global instructions reach the system prompt');
ok(sys.includes('British spelling') && sys.includes('<project_instructions'), "the folder's AGENTS.md reaches the system prompt");
ok(sys.includes('weekly-report') && sys.includes('weekly status report'), 'enabled skill is listed with its description');
ok(sys.includes('team-style'), 'project skill is listed too');
ok(!sys.includes('my-cool-skill'), 'removed skill is not listed');
ok(
  seen.some((entry) => entry.startsWith('TOOL:') && entry.includes('Always list wins first')),
  'the agent can read a user skill through its route'
);
ok(
  !ev.some((e) => e.type === 'error'),
  `no errors in the run: ${ev
    .filter((e) => e.type === 'error')
    .map((e) => e.message)
    .join('; ')}`
);

// changing instructions rebuilds the agent
let glob = 'One';
seen.length = 0;
step = 1;
const svc2 = new AgentService({
  resolveModel: () => new Spy({}),
  spillDir: join(root, 'spill'),
  personal: { instructions: () => glob, skillSources: () => [], userSkillsDir: user }
});
await svc2.send({ threadId: 'A', workspace: ws, model: 'x', permission: 'auto' }, 'hi', () => {});
glob = 'Two';
step = 1;
await svc2.send({ threadId: 'B', workspace: ws, model: 'x', permission: 'auto' }, 'hi', () => {});
ok(seen.some((entry) => entry.includes('One')) && seen.some((entry) => entry.includes('Two')), 'editing instructions takes effect on the next message');
process.exit(bad ? 1 : 0);
