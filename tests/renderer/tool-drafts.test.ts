// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearToolDrafts, startDraftedCall, toolDrafts, updateToolDraft } from '../../src/renderer/src/tool-drafts';

const THREAD = 't';
const hatch = (index: number, chars: number, name?: string) =>
  updateToolDraft(THREAD, { index, name: 'huddle_hatch', chars, ...(name ? { subject: { name } } : {}) });
const subjects = () => (toolDrafts.value[THREAD] ?? []).map((draft) => draft.subject?.name);

test('every call of a message stays listed until it starts', () => {
  clearToolDrafts(THREAD);
  hatch(1, 0);
  hatch(1, 200, 'Counsel');
  hatch(2, 0);
  assert.deepEqual(subjects(), ['Counsel', undefined]);

  hatch(2, 200, 'Analyst');
  startDraftedCall(THREAD, 'huddle_hatch');
  assert.deepEqual(subjects(), ['Analyst']);

  startDraftedCall(THREAD, 'huddle_hatch');
  assert.equal(THREAD in toolDrafts.value, false);
});

test('a message written again drops the calls of the one that was cut off', () => {
  clearToolDrafts(THREAD);
  hatch(0, 200, 'Counsel');
  hatch(1, 200, 'Analyst');
  hatch(0, 0);
  assert.deepEqual(subjects(), [undefined]);
});
