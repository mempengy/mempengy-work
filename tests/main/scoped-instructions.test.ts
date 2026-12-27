import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_INSTRUCTIONS } from '../../src/main/instructions';
import { resolveScopedInstructions } from '../../src/main/agent/scoped-instructions';

const dir = () => mkdtempSync(join(tmpdir(), 'scoped-instructions-'));

test('returns applicable nested instructions shallowest first and prefers AGENTS.md', () => {
  const root = dir();
  mkdirSync(join(root, 'src', 'feature'), { recursive: true });
  writeFileSync(join(root, 'AGENTS.md'), 'root rules');
  writeFileSync(join(root, 'src', 'CLAUDE.md'), 'src rules');
  writeFileSync(join(root, 'src', 'feature', 'CLAUDE.md'), 'feature alias');
  writeFileSync(join(root, 'src', 'feature', 'AGENTS.md'), 'feature rules');

  const rules = resolveScopedInstructions(root, [], 'src/feature/file.ts', 'file');
  assert.deepEqual(
    rules.map(({ directory, text }) => [directory, text]),
    [
      ['src', 'src rules'],
      ['src/feature', 'feature rules']
    ]
  );
  assert.ok(rules.every(({ version }) => /^[a-f0-9]{64}$/.test(version)));
  assert.ok(rules.every(({ path }) => path.startsWith(realpathSync(root))));
});

test('directory targets include their own guidance; missing targets use their nearest existing parent', () => {
  const root = dir();
  mkdirSync(join(root, 'present', 'nested'), { recursive: true });
  writeFileSync(join(root, 'present', 'AGENTS.md'), 'present');
  writeFileSync(join(root, 'AGENTS.md'), 'root is already in prompt');

  assert.deepEqual(
    resolveScopedInstructions(root, [], 'present', 'directory').map(({ directory }) => directory),
    ['present']
  );
  assert.deepEqual(
    resolveScopedInstructions(root, [], 'present/new/deeper/file.ts', 'file').map(({ directory }) => directory),
    ['present']
  );
  assert.deepEqual(resolveScopedInstructions(root, [], '.', 'directory'), []);
});

test('selects an added root exactly and does not read similarly prefixed siblings', () => {
  const parent = dir();
  const added = join(parent, 'workspace');
  const sibling = `${added}-other`;
  mkdirSync(join(added, 'src'), { recursive: true });
  mkdirSync(join(sibling, 'src'), { recursive: true });
  writeFileSync(join(added, 'src', 'AGENTS.md'), 'added root rule');
  writeFileSync(join(sibling, 'src', 'AGENTS.md'), 'wrong sibling');

  const rules = resolveScopedInstructions(added, [added], join(added, 'src', 'file.ts'), 'file');
  assert.deepEqual(
    rules.map(({ root, directory, text }) => [root, directory, text]),
    [[added, 'src', 'added root rule']]
  );
});

test('reads fresh content and returns a changed content version', () => {
  const root = dir();
  mkdirSync(join(root, 'src'));
  const instructionPath = join(root, 'src', 'AGENTS.md');
  writeFileSync(instructionPath, 'first');
  const first = resolveScopedInstructions(root, [], 'src/a.ts', 'file')[0];
  writeFileSync(instructionPath, 'second');
  const second = resolveScopedInstructions(root, [], 'src/a.ts', 'file')[0];

  assert.equal(first.text, 'first');
  assert.equal(second.text, 'second');
  assert.notEqual(first.version, second.version);
  assert.equal(readFileSync(instructionPath, 'utf8'), 'second');
});

test('bounds aggregate text while retaining the deepest guidance and marking omitted paths', () => {
  const root = dir();
  const nested = join(root, 'src');
  const deepest = join(nested, 'feature');
  mkdirSync(deepest, { recursive: true });
  writeFileSync(join(nested, 'AGENTS.md'), 'r'.repeat(MAX_INSTRUCTIONS));
  writeFileSync(join(deepest, 'AGENTS.md'), 'deep rule');

  const rules = resolveScopedInstructions(root, [], 'src/feature/file.ts', 'file');
  assert.equal(
    rules.reduce((total, rule) => total + rule.text.length, 0),
    MAX_INSTRUCTIONS
  );
  assert.equal(rules[0].text.length, MAX_INSTRUCTIONS - 'deep rule'.length);
  assert.equal(rules[0].truncated, true);
  assert.equal(rules[1].text, 'deep rule');
  assert.equal(rules[1].truncated, false);
});

test('does not follow an instruction symlink outside its permitted root', () => {
  const root = dir();
  const outside = dir();
  mkdirSync(join(root, 'src'));
  writeFileSync(join(outside, 'AGENTS.md'), 'outside secret');
  symlinkSync(join(outside, 'AGENTS.md'), join(root, 'src', 'AGENTS.md'));

  assert.deepEqual(resolveScopedInstructions(root, [], 'src/file.ts', 'file'), []);
});

test('ignores virtual routes and Git metadata', () => {
  const root = dir();
  mkdirSync(join(root, '.git', 'nested'), { recursive: true });
  mkdirSync(join(root, 'skills', 'nested'), { recursive: true });
  writeFileSync(join(root, '.git', 'nested', 'AGENTS.md'), 'git');
  writeFileSync(join(root, 'skills', 'nested', 'AGENTS.md'), 'skill');

  assert.deepEqual(resolveScopedInstructions(root, [], '.git/nested/file', 'file'), []);
  assert.deepEqual(resolveScopedInstructions(root, [], 'skills/nested/file', 'file'), []);
});
