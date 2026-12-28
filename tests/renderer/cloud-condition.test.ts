import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

const page = globalThis as { window?: unknown; innerWidth?: number; addEventListener?: unknown; localStorage?: unknown };
page.window ??= {};
page.innerWidth ??= 1200;
page.addEventListener ??= () => undefined;
page.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
const { cloudCondition, markStale, placeStatus } = await import('@mempengy/ui/state/place-status');
const { noticeText } = await import('@mempengy/ui/state/notice');
const { describeConnectError, describeReconnectError } = await import('@mempengy/ui/components/sidebar/connect-cloud-error');

beforeEach(() => (placeStatus.value = {}));

test('a cloud nobody has heard from is being checked, not connected', () => {
  assert.equal(cloudCondition('cloud'), 'checking');
});

test('each status the connection reports maps to what a person is told', () => {
  placeStatus.value = { a: 'connected', b: 'disconnected', c: 'sign-in-required', d: 'stale' };
  assert.deepEqual(['a', 'b', 'c', 'd'].map(cloudCondition), ['online', 'offline', 'sign-in-required', 'offline']);
});

test('a library that arrives shows the cloud answers, and one that fails does not', () => {
  markStale([
    { placeId: 'up', tree: { workspaces: [], projects: [] } as never, threads: [] },
    { placeId: 'down', error: 'Cloud is unavailable' }
  ]);
  assert.equal(cloudCondition('up'), 'online');
  assert.equal(cloudCondition('down'), 'offline');
});

test('a failed library does not hide that signing in again is needed', () => {
  placeStatus.value = { cloud: 'sign-in-required' };
  markStale([{ placeId: 'cloud', error: 'Cloud is unavailable' }]);
  assert.equal(cloudCondition('cloud'), 'sign-in-required');
});

test('the network error words are never what a person reads', () => {
  const { title, body } = describeConnectError(new Error('fetch failed'), 'pengy.example.com');
  assert.match(title, /pengy\.example\.com/);
  assert.doesNotMatch(`${title} ${body}`, /fetch failed/);
  assert.match(noticeText({ title, body }) ?? '', /Couldn’t reach/);
});

test('the new reachability messages still read as unreachable or slow in the connect dialog', () => {
  assert.match(describeConnectError(new Error("Can't reach pengy.example.com. It may be offline."), 'pengy.example.com').title, /Couldn’t reach/);
  assert.match(describeConnectError(new Error('pengy.example.com took too long to answer.'), 'pengy.example.com').title, /didn’t finish/);
});

test('signing in again to a saved cloud never tells a person to check the link for typos', () => {
  const host = 'pengy.example.com';
  const failures = [
    new Error(`Can't reach ${host}. It may be offline.`),
    new Error('unable to verify the first certificate'),
    new Error(`${host} took too long to answer.`),
    new Error('Invalid cloud discovery response'),
    new Error('something else')
  ];
  const messages = failures.map((failure) => describeReconnectError(failure, host));
  assert.deepEqual(
    messages.map(({ title }) => title),
    [
      `Can’t reach ${host}`,
      `Can’t verify ${host}`,
      `${host} took too long to answer`,
      `${host} doesn’t look like a Mempengy cloud`,
      `Couldn’t sign in to ${host}`
    ]
  );
  for (const { title, body } of messages) {
    assert.doesNotMatch(`${title} ${body}`, /typo|fetch failed/i);
  }
});
