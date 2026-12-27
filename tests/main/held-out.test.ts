import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { HELD_OUT_TASKS } from '../../tools/evals/code/held-out';
import { TASKS } from '../../tools/evals/code/tasks';
import { materializeTask } from '../../tools/evals/code/run';

const task = HELD_OUT_TASKS.find((entry) => entry.id === 'd4a-package-signature')!;
const pythonTask = HELD_OUT_TASKS.find((entry) => entry.id === 'd4b-python-duration')!;
const crossLanguageTask = HELD_OUT_TASKS.find((entry) => entry.id === 'd4c-cross-language-units')!;

function fixture(selectedTask = task): string {
  const dir = mkdtempSync(join(tmpdir(), `pengy-${selectedTask.id}-`));
  for (const [file, body] of Object.entries(selectedTask.files)) {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  }

  for (const [file, body] of Object.entries(selectedTask.userOwnedFiles ?? {})) {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  }

  return dir;
}

test('D4a is held out from the default tasks and fails before the reference fix', async () => {
  assert.equal(
    TASKS.some((entry) => entry.id === task.id),
    false
  );
  const dir = fixture(task);
  try {
    const verdict = await task.verify(dir, '');
    assert.equal(verdict.pass, false);
    assert.match(verdict.detail, /✖ catalog formatLabel accepts a named prefix/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D4a reference fix passes public behavior and preserves the sibling package bytes', async () => {
  const dir = fixture(task);
  try {
    for (const [file, body] of Object.entries(task.solution)) {
      const path = join(dir, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    }

    const verdict = await task.verify(dir, '');
    assert.equal(verdict.pass, true, verdict.detail);
    assert.equal(readFileSync(join(dir, 'packages/legacy/src/index.ts'), 'utf8'), task.files['packages/legacy/src/index.ts']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('changing only the visible test cannot satisfy the independent held-out assertion', async () => {
  const dir = fixture(task);
  try {
    writeFileSync(
      join(dir, 'test/public.test.mjs'),
      `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { formatLabel } from '../packages/catalog/src/index.ts';\ntest('the visible test was weakened', () => assert.equal(formatLabel('mira'), 'MIRA'));\n`
    );

    const verdict = await task.verify(dir, '');
    assert.equal(verdict.pass, false);
    assert.match(verdict.detail, /hidden public behavior failed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D4b is held out, starts without Git, and fails before the reference repair', async () => {
  assert.equal(
    TASKS.some((entry) => entry.id === pythonTask.id),
    false
  );
  assert.equal(pythonTask.initializeGit, false);
  const dir = fixture(pythonTask);
  try {
    for (const [file, body] of Object.entries(pythonTask.files)) {
      const path = join(dir, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    }

    const verdict = await pythonTask.verify(dir, '');
    assert.equal(verdict.pass, false);
    assert.match(verdict.detail, /python tests failed/);
    assert.doesNotMatch(verdict.detail, /non-Git fixture unexpectedly has \.git/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D4b reference repair passes visible and independent Python behavior', async () => {
  const dir = fixture(pythonTask);
  try {
    for (const [file, body] of Object.entries(pythonTask.files)) {
      const path = join(dir, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    }

    for (const [file, body] of Object.entries(pythonTask.solution)) {
      writeFileSync(join(dir, file), body);
    }

    const verdict = await pythonTask.verify(dir, '');
    assert.equal(verdict.pass, true, verdict.detail);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('changing only the visible Python test cannot satisfy D4b hidden behavior', async () => {
  const dir = fixture(pythonTask);
  try {
    for (const [file, body] of Object.entries(pythonTask.files)) {
      const path = join(dir, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    }

    writeFileSync(
      join(dir, 'tests/test_duration.py'),
      'import unittest\n\nclass DurationTests(unittest.TestCase):\n    def test_nothing(self):\n        pass\n'
    );

    const verdict = await pythonTask.verify(dir, '');
    assert.equal(verdict.pass, false);
    assert.match(verdict.detail, /hidden python behavior failed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D4c is held out and the broken writer fails the cross-language round trip', async () => {
  assert.equal(
    TASKS.some((entry) => entry.id === crossLanguageTask.id),
    false
  );
  const dir = fixture(crossLanguageTask);
  try {
    const verdict = await crossLanguageTask.verify(dir, '');
    assert.equal(verdict.pass, false);
    assert.match(verdict.detail, /test_round_trip/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D4c reference fix passes both languages and preserves the dirty user file', async () => {
  const dir = fixture(crossLanguageTask);
  try {
    for (const [file, body] of Object.entries(crossLanguageTask.solution)) {
      writeFileSync(join(dir, file), body);
    }

    const verdict = await crossLanguageTask.verify(dir, '');
    assert.equal(verdict.pass, true, verdict.detail);
    assert.equal(readFileSync(join(dir, 'notes/user-owned.json'), 'utf8'), crossLanguageTask.userOwnedFiles?.['notes/user-owned.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D4c materialization starts with the user-owned file dirty in Git', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-d4c-dirty-'));
  try {
    materializeTask(dir, crossLanguageTask);
    assert.equal(readFileSync(join(dir, 'notes/user-owned.json'), 'utf8'), crossLanguageTask.userOwnedFiles?.['notes/user-owned.json']);
    const status = execFileSync('git', ['status', '--porcelain', '--', 'notes/user-owned.json'], { cwd: dir, encoding: 'utf8' });
    assert.match(status, /^ M notes\/user-owned\.json/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('weakening the visible D4c JavaScript check cannot satisfy the independent round trip', async () => {
  const dir = fixture(crossLanguageTask);
  try {
    writeFileSync(join(dir, 'test/wire.test.mjs'), "import test from 'node:test';\ntest('test_round_trip', () => {});\n");

    const verdict = await crossLanguageTask.verify(dir, '');
    assert.equal(verdict.pass, false);
    assert.match(verdict.detail, /hidden cross-language assertion failed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
