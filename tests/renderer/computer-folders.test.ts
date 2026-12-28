// Choosing a folder on the person's computer: one request at a time, answered when the dialog closes, asked of the host the workspace is on.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const calls: { channel: string; args: unknown[] }[] = [];
const bridge = {
  surface: 'electron' as const,
  invoke: async (channel: string, ...args: unknown[]): Promise<unknown> => {
    calls.push({ channel, args });

    return { root: '/workspace', path: '/workspace', parent: null, folders: ['a'] };
  }
};
Object.assign(globalThis, {
  innerWidth: 1600,
  requestIdleCallback: () => 1,
  addEventListener: () => {},
  removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  window: { pengy: bridge }
});

const { browseComputer, chooseComputerFolder, closeComputerFolders, computerFolderRequest } = await import('@mempengy/ui/state/computer-folders');

beforeEach(() => {
  calls.length = 0;
  computerFolderRequest.value = null;
});

test('a request waits for the dialog and is answered with the folder that was chosen', async () => {
  const chosen = chooseComputerFolder('w1');
  assert.equal(computerFolderRequest.value?.workspaceId, 'w1');
  closeComputerFolders('/workspace/app');

  assert.equal(await chosen, '/workspace/app');
  assert.equal(computerFolderRequest.value, null);
});

test('closing without choosing answers null, and closing with nothing open does nothing', async () => {
  const chosen = chooseComputerFolder('w1');
  closeComputerFolders(null);
  assert.equal(await chosen, null);
  assert.doesNotThrow(() => closeComputerFolders('/x'));
});

test('a second request answers the first with null instead of leaving it waiting for ever', async () => {
  const first = chooseComputerFolder('w1');
  const second = chooseComputerFolder('w2');

  assert.equal(await first, null);
  assert.equal(computerFolderRequest.value?.workspaceId, 'w2');
  closeComputerFolders('/y');
  assert.equal(await second, '/y');
});

test('the browser asks the server for the folders of the workspace, starting at its project folder when no path is given', async () => {
  const chosen = chooseComputerFolder('w1');
  const request = computerFolderRequest.value!;
  const listing = await browseComputer(request);
  await browseComputer(request, '/workspace/a');
  closeComputerFolders(null);
  await chosen;

  assert.deepEqual(listing?.folders, ['a']);
  assert.deepEqual(
    calls.map((call) => [call.channel, call.args]),
    [
      ['compute:folders', [undefined, 'w1']],
      ['compute:folders', ['/workspace/a', 'w1']]
    ]
  );
});
