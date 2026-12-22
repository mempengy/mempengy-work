import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HUDDLE_TASKS, startingDocument } from '../../../evals/huddle/tasks';
import { PRESET_HATS } from '../../../src/shared/huddle/hats';

test('there are 12 tasks, three for each kind', () => {
  assert.equal(HUDDLE_TASKS.length, 12);
  const kinds = HUDDLE_TASKS.map((t) => t.kind);
  for (const k of ['pricing', 'contract', 'launch', 'research']) {
    assert.equal(kinds.filter((x) => x === k).length, 3, k);
  }
});

test('every task has a fixture, 5 to 8 rubric points, 1 to 3 traps, and experts that exist', () => {
  const ids = new Set(HUDDLE_TASKS.map((t) => t.id));
  assert.equal(ids.size, HUDDLE_TASKS.length, 'ids are unique');
  for (const t of HUDDLE_TASKS) {
    assert.ok(existsSync(fileURLToPath(new URL(`../../../evals/huddle/fixtures/${t.fixture}`, import.meta.url))), `${t.id} fixture`);
    assert.ok(startingDocument(t).length > 100, `${t.id} fixture has content`);
    assert.ok(t.rubric.length >= 5 && t.rubric.length <= 8, `${t.id} rubric size`);
    assert.ok(t.traps.length >= 1 && t.traps.length <= 3, `${t.id} trap count`);
    for (const h of t.hats) {
      assert.ok(
        PRESET_HATS.some((p) => p.id === h),
        `${t.id} expert ${h}`
      );
    }

    for (const trap of t.traps) {
      assert.ok(t.hats.includes(trap.caughtBy), `${t.id} trap caught by a huddle expert`);
    }
  }
});
