import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ThreadRow } from '../../src/shared/ipc';

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((done) => (resolve = done));

  return { promise, resolve };
}

const row = (id: string) => ({ id, mode: 'work', workspaceId: 'home', projectId: null }) as ThreadRow;
const recent = row('recent');
const tree = { workspaces: [{ id: 'home' }], projects: [] };
const activation = deferred<void>();
const page = deferred<{ rows: ThreadRow[]; more: boolean }>();
const requests: string[] = [];
const bridge = {
  initialLibrary: async () => ({ tree, page: { rows: [recent], more: true } }),
  invoke: async (channel: string) => {
    requests.push(channel);
    switch (channel) {
      case 'projects:activate':
        await activation.promise;

        return { onboarded: true };
      case 'threads:page':
        return page.promise;
      case 'threads:list':
        return [row('replacement')];
      default:
        throw new Error(channel);
    }
  }
};
Object.assign(globalThis, { window: { pengy: bridge }, requestIdleCallback: () => 1 });
const { initState } = await import('../../src/renderer/src/state/start');
const { allThreads, activeWorkspaceId, loadNextPage, refreshThreads } = await import('../../src/renderer/src/state/library');
const { draftText, setDraftText } = await import('../../src/renderer/src/state/drafts');
const { settings } = await import('../../src/renderer/src/state/settings');

test('a draft accepts input before activation and stale history cannot replace a refreshed list', async () => {
  const uncovered = deferred<void>();
  const started = initState(uncovered.resolve);
  await uncovered.promise;
  assert.equal(activeWorkspaceId.value, 'home');
  assert.deepEqual(allThreads.value, [recent]);
  assert.deepEqual(requests, ['projects:activate']);
  assert.equal(settings.value, null);
  setDraftText('typed while starting');
  activation.resolve();
  await started;
  assert.equal(draftText.value, 'typed while starting');
  assert.equal(settings.peek()?.onboarded, true);

  const pending = loadNextPage();
  await refreshThreads();
  page.resolve({ rows: [row('old')], more: false });
  await pending;
  assert.deepEqual(allThreads.value, [row('replacement')]);
});
