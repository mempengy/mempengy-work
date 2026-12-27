import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HUDDLE_TASKS, startingDocument } from '../../../tools/evals/huddle/tasks';
import { PRESET_HATS } from '@mempengy/shared/features/huddle/common/hats';

test('there are 12 tasks, three for each kind', () => {
  assert.equal(HUDDLE_TASKS.length, 12);
  const kinds = HUDDLE_TASKS.map((kind) => kind.kind);
  for (const kind of ['pricing', 'contract', 'launch', 'research']) {
    assert.equal(kinds.filter((other) => other === kind).length, 3, kind);
  }
});

test('every task has a fixture, 5 to 8 rubric points, 1 to 3 traps, and experts that exist', () => {
  const ids = new Set(HUDDLE_TASKS.map((taskId) => taskId.id));
  assert.equal(ids.size, HUDDLE_TASKS.length, 'ids are unique');
  for (const task of HUDDLE_TASKS) {
    assert.ok(existsSync(fileURLToPath(new URL(`../../../tools/evals/huddle/fixtures/${task.fixture}`, import.meta.url))), `${task.id} fixture`);
    assert.ok(startingDocument(task).length > 100, `${task.id} fixture has content`);
    assert.ok(task.rubric.length >= 5 && task.rubric.length <= 8, `${task.id} rubric size`);
    assert.ok(task.traps.length >= 1 && task.traps.length <= 3, `${task.id} trap count`);
    for (const hatId of task.hats) {
      assert.ok(
        PRESET_HATS.some((preset) => preset.id === hatId),
        `${task.id} expert ${hatId}`
      );
    }

    for (const trap of task.traps) {
      assert.ok(task.hats.includes(trap.caughtBy), `${task.id} trap caught by a huddle expert`);
    }
  }
});
