// A window in a browser asks the server nothing that only the desktop app can do: the server with containers refuses such calls.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const requests: string[] = [];
const opened: string[] = [];
const bridge = {
  surface: 'web',
  on: () => () => {},
  invoke: async (channel: string) => {
    requests.push(channel);

    return channel === 'providers:startDeviceAuth' ? { providerId: 'openai', status: 'pending' } : null;
  }
};
Object.assign(globalThis, {
  innerWidth: 1600,
  requestIdleCallback: () => 1,
  addEventListener: () => {},
  removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  window: { pengy: bridge, open: (address: string) => opened.push(address) }
});

const { connectOpenRequests } = await import('@mempengy/ui/state/start');
const { providerActions } = await import('@mempengy/ui/state/providers');
const { createSettingsScope } = await import('@mempengy/ui/state/settings-scope');

beforeEach(() => {
  requests.length = 0;
  opened.length = 0;
});

test('a folder to open is asked for in the desktop app only', async () => {
  connectOpenRequests(Promise.resolve());
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(requests, []);

  bridge.surface = 'electron';
  connectOpenRequests(Promise.resolve());
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(requests, ['app:takeOpenRequest']);
  bridge.surface = 'web';
});

test('the page of a provider sign-in is opened by the window, and only if it is a web address', async () => {
  const providers = providerActions(createSettingsScope(null, null));
  await providers.startDeviceAuth('openai');
  await providers.openProviderAuthUrl('openai', 'https://sign-in.example/device');
  await providers.openProviderAuthUrl('openai', 'file:///etc/passwd');
  await providers.openProviderAuthUrl('openai');
  assert.deepEqual(requests, ['providers:startDeviceAuth']);
  assert.deepEqual(opened, ['https://sign-in.example/device']);
});
