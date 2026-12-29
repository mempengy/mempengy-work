// The huddle's own settings file: what it keeps, what it refuses, and when it says the tools changed.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HuddleSettingsStore } from '@mempengy/features/huddle/server/settings';
import { createSettingsFile } from '@mempengy/core/settings-file';
import { diskFile } from '@mempengy/core/user-files';
import { DEFAULT_HUDDLE_SETTINGS } from '@mempengy/shared/features/huddle/common/settings';

function openStore(stored?: object) {
  const dir = mkdtempSync(join(tmpdir(), 'huddle-settings-'));
  if (stored) {
    writeFileSync(join(dir, 'huddle.json'), JSON.stringify(stored));
  }

  return { store: new HuddleSettingsStore(createSettingsFile(diskFile(join(dir, 'huddle.json')))), file: join(dir, 'huddle.json') };
}

test('without a file, huddles are off and every limit is its default', () => {
  assert.deepEqual(openStore().store.get(), DEFAULT_HUDDLE_SETTINGS);
});

test('a limit out of range is not kept, and one in the file reads as the default', () => {
  const { store } = openStore({ threadLimit: 500, depthLimit: 0, budget: 5 });
  assert.deepEqual(store.get(), DEFAULT_HUDDLE_SETTINGS);
  store.update({ threadLimit: 8, depthLimit: 15 });
  store.update({ threadLimit: 1, depthLimit: 2.5 });
  assert.deepEqual([store.get().threadLimit, store.get().depthLimit], [8, 15]);
});

test('a change is saved in the huddle file', () => {
  const { store, file } = openStore();
  store.update({ isEnabled: true, budget: 2_000_000 });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...DEFAULT_HUDDLE_SETTINGS, isEnabled: true, budget: 2_000_000 });
});

test('only a change to the tools tells the agents to be built again', () => {
  const { store } = openStore();
  let changes = 0;
  store.toolsChanged.on(() => changes++);
  store.update({ budget: 1_000_000, threadLimit: 6 });
  assert.equal(changes, 0);
  store.update({ isEnabled: true });
  store.update({ canHatch: false });
  store.update({ canHatch: false });
  assert.equal(changes, 2);
});
