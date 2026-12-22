import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toolsForMode } from '../../src/main/agent/modes';
import { codingPrompt, systemPrompt } from '../../src/main/agent/prompts';

const names = [
  'bash',
  'bash_start',
  'web_search',
  'read_document',
  'ask_user',
  'memory_save',
  'browser_navigate',
  'artifact_create',
  'artifact_edit',
  'flow_create',
  'a2ui_show',
  'html_update',
  'write_docx',
  'write_xlsx'
];
const tools = names.map((name) => ({ name }));
const sb = { enabled: true, network: false };

test('a work chat keeps every tool', () => {
  assert.deepEqual(
    toolsForMode('work', tools).map((tool) => tool.name),
    names
  );
});

test('a code chat keeps every tool, including artifacts and Office files, and adds the code tools', () => {
  assert.deepEqual(
    toolsForMode('code', tools).map((tool) => tool.name),
    names
  );
});

test('a work chat does not get the code tools', () => {
  const withCode = [...tools, { name: 'search' }, { name: 'multi_edit' }, { name: 'git_diff' }, { name: 'run_checks' }];
  assert.deepEqual(
    toolsForMode('work', withCode).map((tool) => tool.name),
    names
  );
  assert.equal(toolsForMode('code', withCode).length, withCode.length);
});

test('the coding prompt is about code and says when to use an artifact instead of a file', () => {
  const prompt = codingPrompt(sb, 'Project note.');
  assert.match(prompt, /coding agent/);
  assert.match(prompt, /Project note\./);
  assert.match(prompt, /write_file/);
  assert.match(prompt, /artifact_create/);
  assert.match(systemPrompt(sb, ''), /artifact_create/);
});
