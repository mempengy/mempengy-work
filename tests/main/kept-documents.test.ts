// KeptDocuments change notifications: firing on external updates, skipping unchanged or pending files, and wiring through SettingsFile.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContainerData } from '@mempengy/core/container/protocol';
import { KeptDocuments } from '@mempengy/core/container/runtime/kept-documents';
import { Outbox } from '@mempengy/core/container/runtime/outbox';
import { createSettingsFile } from '@mempengy/core/settings-file';
import { HuddleSettingsStore } from '@mempengy/features/huddle/server/settings';

function createDocs(isKept: (name: string) => boolean = () => false, changeDocument: () => Promise<void> = async () => undefined) {
  const outbox = new Outbox();
  const controlData = { setup: { changeDocument } } as unknown as ContainerData;

  return { documents: new KeptDocuments(controlData, outbox, isKept), outbox };
}

test('apply notifies watchers and changed only when a document is added, updated, or deleted', () => {
  const { documents } = createDocs(() => true);
  let allChanges = 0;
  let watchedChanges = 0;
  documents.changed.on(() => allChanges++);
  const stop = documents.watch('/settings/scratchpad.json', () => watchedChanges++);

  documents.apply({ 'scratchpad.json': '{"enabled":true}' });
  assert.equal(allChanges, 1);
  assert.equal(watchedChanges, 1);
  assert.equal(documents.read('/other/scratchpad.json'), '{"enabled":true}');

  // Identical content does not notify.
  documents.apply({ 'scratchpad.json': '{"enabled":true}' });
  assert.equal(allChanges, 1);
  assert.equal(watchedChanges, 1);

  // Updating another document emits `changed` without calling unrelated watchers.
  documents.apply({ 'scratchpad.json': '{"enabled":true}', 'codegraph.json': '{"enabled":true}' });
  assert.equal(allChanges, 2);
  assert.equal(watchedChanges, 1);

  // Deleting the watched document notifies both.
  documents.apply({ 'codegraph.json': '{"enabled":true}' });
  assert.equal(allChanges, 3);
  assert.equal(watchedChanges, 2);
  assert.equal(documents.read('scratchpad.json'), undefined);

  // Unsubscribing stops watcher calls.
  stop();
  documents.apply({ 'scratchpad.json': '{"enabled":false}' });
  assert.equal(allChanges, 4);
  assert.equal(watchedChanges, 2);
});

test('apply skips and does not notify for a document with unsent local changes', () => {
  let resolveSend!: () => void;
  const pending = new Promise<void>((resolve) => {
    resolveSend = resolve;
  });
  const { documents } = createDocs(
    (name) => name === 'memory.json',
    () => pending
  );
  let allChanges = 0;
  documents.changed.on(() => allChanges++);

  documents.write('memory.json', '{"notes":[{"id":1,"text":"local","at":1}]}');
  documents.apply({ 'memory.json': '{"notes":[{"id":1,"text":"remote","at":1}]}' });
  assert.equal(allChanges, 0);
  assert.equal(documents.read('memory.json'), '{"notes":[{"id":1,"text":"local","at":1}]}');

  resolveSend();
});

test('HuddleSettingsStore reloads and emits toolsChanged when KeptDocuments updates huddle.json', () => {
  const { documents } = createDocs();
  const settingsFile = createSettingsFile('/settings', 'huddle', documents);
  const store = new HuddleSettingsStore(settingsFile);
  let toolChanges = 0;
  store.toolsChanged.on(() => toolChanges++);

  assert.equal(store.get().isEnabled, false);

  // Non-tool field updates state without rebuilding agents.
  documents.apply({ 'huddle.json': JSON.stringify({ budget: 1_000_000 }) });
  assert.equal(store.get().budget, 1_000_000);
  assert.equal(toolChanges, 0);

  // Enabling the feature updates state and emits toolsChanged.
  documents.apply({ 'huddle.json': JSON.stringify({ isEnabled: true, budget: 1_000_000 }) });
  assert.equal(store.get().isEnabled, true);
  assert.equal(toolChanges, 1);

  // Disposing stops listening.
  store.dispose();
  documents.apply({ 'huddle.json': JSON.stringify({ isEnabled: false }) });
  assert.equal(store.get().isEnabled, true);
  assert.equal(toolChanges, 1);
});
