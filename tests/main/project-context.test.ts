import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendProjectNote, NOTE_HEADING, readProject, saveProject } from '@mempengy/core/instructions';
import { describeLayout, repoMap } from '@mempengy/core/repo-map';
import { toolsForMode } from '@mempengy/core/agent/modes';
import { instructionTools } from '@mempengy/core/agent/tools/instruction-tools';
import { interruptFor } from '@mempengy/core/agent/permissions';
import { CHANGES_THINGS } from '@mempengy/core/agent/plan-mode';

const dir = () => mkdtempSync(join(tmpdir(), 'ctx-'));

test('CLAUDE.md is read when there is no AGENTS.md, and AGENTS.md wins when both exist', () => {
  const directory = dir();
  assert.equal(readProject(directory)?.exists, false);
  writeFileSync(join(directory, 'CLAUDE.md'), 'use tabs');
  assert.deepEqual([readProject(directory)?.content, readProject(directory)?.path.split('/').pop()], ['use tabs', 'CLAUDE.md']);
  saveProject(directory, 'use spaces'); // saving edits the file that is read, so the two never drift apart
  assert.equal(readFileSync(join(directory, 'CLAUDE.md'), 'utf8'), 'use spaces\n');
  writeFileSync(join(directory, 'AGENTS.md'), 'agents wins');
  assert.equal(readProject(directory)?.content, 'agents wins');
});

test('a note is added under its own heading, once, and never changes what was there', () => {
  const directory = dir();
  appendProjectNote(directory, 'Run one test with `npm test -- file`.');
  assert.equal(readFileSync(join(directory, 'AGENTS.md'), 'utf8'), `${NOTE_HEADING}\n\n- Run one test with \`npm test -- file\`.\n`);
  appendProjectNote(directory, 'Run one test with `npm test -- file`.');
  appendProjectNote(directory, 'Second\nnote   here');
  const text = readFileSync(join(directory, 'AGENTS.md'), 'utf8');
  assert.equal(text.match(/Run one test/g)?.length, 1);
  assert.match(text, /- Second note here\n$/);
  // The user adds sections after ours; later notes still land in ours.
  writeFileSync(join(directory, 'AGENTS.md'), `# Rules\n\nBe kind.\n\n${NOTE_HEADING}\n\n- one\n\n# Other\n\nstuff\n`);
  appendProjectNote(directory, 'two');
  assert.equal(readFileSync(join(directory, 'AGENTS.md'), 'utf8'), `# Rules\n\nBe kind.\n\n${NOTE_HEADING}\n\n- one\n- two\n\n# Other\n\nstuff\n`);
});

test('a note must be short and non-empty', () => {
  const directory = dir();
  assert.throws(() => appendProjectNote(directory, '   '), /empty/);
  assert.throws(() => appendProjectNote(directory, 'x'.repeat(401)), /400/);
});

test('the note tool is for code chats only, asks first (outside auto), and is a change in plan mode', async () => {
  const tools = instructionTools();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['propose_instructions']
  );
  assert.equal(toolsForMode('work', tools).length, 0);
  assert.equal(toolsForMode('code', tools).length, 1);
  assert.ok('propose_instructions' in interruptFor('ask'));
  assert.ok('propose_instructions' in interruptFor('edits'));
  assert.ok(!('propose_instructions' in interruptFor('auto')));
  assert.ok(CHANGES_THINGS.has('propose_instructions'));
  const directory = dir();
  assert.match(
    String(
      await (tools[0] as unknown as { invoke: (input: object, config: object) => Promise<unknown> }).invoke(
        { note: 'Use pnpm.' },
        { configurable: { workspace: directory } }
      )
    ),
    /Added to AGENTS.md/
  );
  assert.match(readFileSync(join(directory, 'AGENTS.md'), 'utf8'), /- Use pnpm\./);
});

test('the repo map names languages, folders, notable files and tests, and stays small and stable', () => {
  const files = [
    'package.json',
    'README.md',
    'src/main/a.ts',
    'src/main/b.ts',
    'src/renderer/c.tsx',
    'src/shared/d.ts',
    'tests/main/a.test.ts',
    'tools/scripts/x.py',
    'docs/plan.md'
  ];
  const map = describeLayout(files);
  assert.match(map, /Languages: TypeScript, Python/);
  assert.match(map, /Top-level files: README.md, package.json/);
  assert.match(map, /- src\/ \(main, renderer, shared\)/);
  assert.match(map, /Tests: tests/);
  // Adding a file in an existing folder does not change the text, so the agent is not rebuilt for it.
  assert.equal(describeLayout([...files, 'src/main/e.ts']).replace(/Languages.*\n/, ''), map.replace(/Languages.*\n/, ''));
  assert.ok(describeLayout(Array.from({ length: 5000 }, (_, i) => `d${i % 300}/s${i % 50}/f${i}.ts`)).length <= 1800);
});

test('the repo map of a folder that is not a git repository lists its top level', async () => {
  const directory = dir();
  writeFileSync(join(directory, 'main.py'), '');
  assert.match(await repoMap(directory), /Top level: main\.py/);
});
