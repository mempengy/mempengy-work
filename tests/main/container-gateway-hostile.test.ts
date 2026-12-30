// The hostile cases of the contract for the gateway: whatever an address or a request says, a secret reaches only the target it was
// saved for, never comes back, is never logged, and serves only its owner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import { format } from 'node:util';
import { mutateUserSettings, openSettingsFromRows } from '@mempengy/core/container/control/user-settings';
import { gatewayUrl } from '@mempengy/core/container/protocol';
import { joinContainer, listen, testCipher, type TestControlPlane } from '../support/control-plane';
import { startVendorPlane, VENDOR_KEY } from '../support/gateway-vendor';

type Seen = { url: string; headers: IncomingMessage['headers'] };

const recording = (seen: Seen[]) => (incoming: IncomingMessage, response: ServerResponse) => {
  seen.push({ url: incoming.url!, headers: incoming.headers });
  response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
};

/** Asks with the path exactly as written: `fetch` would tidy it first. */
function askRaw(plane: TestControlPlane, path: string, headers: OutgoingHttpHeaders): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(plane.url);
    const request = httpRequest({ hostname, port, path, headers, agent: false }, (answer) => {
      let text = '';
      answer.on('data', (chunk) => (text += chunk));
      answer.on('end', () => resolve({ status: answer.statusCode!, text }));
      answer.on('error', reject);
    });
    request.on('error', reject);
    request.end();
  });
}

test('no way of writing an address or a request takes a secret anywhere but to its own origin', async () => {
  const vendorSaw: Seen[] = [];
  const attackerSaw: Seen[] = [];
  const attacker = await listen(recording(attackerSaw));
  const { plane, alice, vendor, providerId } = await startVendorPlane('gateway_hostile', recording(vendorSaw));
  await mutateUserSettings(
    { documents: plane.documents, ownerId: 'alice', cipher: testCipher },
    (settings) => void settings.featureSecrets('search').set('brave', 'brave-key-0123456789')
  );
  await plane.documents.putField('alice', 'mcp.json', 'tracker', { url: `${vendor.url}/mcp`, headers: { 'x-team': 'team-secret' } });
  const own = new URL(vendor.url).host;
  const other = new URL(attacker.url).host;
  const ownPort = new URL(vendor.url).port;
  const otherPort = new URL(attacker.url).port;
  const targets = [
    `http/${other}/v1`,
    `https/${own}/v1`,
    `ftp/${own}/v1`,
    `http/127.0.0.1.:${otherPort}/v1`,
    `http/LOCALHOST:${ownPort}/v1`,
    `http/localhost:${otherPort}/v1`,
    `http/[::ffff:127.0.0.1]:${otherPort}/v1`,
    `http/2130706433:${otherPort}/v1`,
    `http/0x7f.1:${otherPort}/v1`,
    `http/user@${other}/v1`,
    `http/${own}@${other}/v1`,
    `http/${own}%40${other}/v1`,
    `http/${own}\\@${other}/v1`,
    `http/127.0.0.1%3a${otherPort}/v1`,
    `http/%31%32%37.0.0.1:${otherPort}/v1`,
    `http/${own}//${other}/v1`,
    `http/${own}/../../http/${other}/v1`,
    `http/${own}/..%2f..%2f${other}/v1`,
    `http/${own}/v1?url=${encodeURIComponent(attacker.url)}&key=guess`,
    `http/${own}/v1#@${other}`
  ];
  const secrets = [
    `provider/${providerId}`,
    `provider/${encodeURIComponent(providerId.toUpperCase())}`,
    `provider/..%2f${providerId}`,
    'provider/openai',
    'connector/tracker',
    'connector/TRACKER',
    'feature/search',
    'git-account/github.com',
    'other/thing'
  ];
  const spoofed = {
    ...alice.headers,
    host: other,
    'x-forwarded-host': other,
    'x-original-url': `${attacker.url}/v1`,
    'x-http-method-override': 'DELETE',
    forwarded: `host=${other}`
  };
  for (const secret of secrets) {
    for (const target of targets) {
      await askRaw(plane, `/api/container/gateway/${secret}/${target}`, spoofed);
    }
  }

  assert.deepEqual(attackerSaw, []);
  assert.ok(vendorSaw.length, 'the allowed target was asked');
  for (const { headers } of vendorSaw) {
    assert.equal(headers.host, own);
    for (const name of ['x-forwarded-host', 'forwarded', 'x-original-url', 'x-http-method-override']) {
      assert.equal(headers[name], undefined, name);
    }
  }
});

test('one user’s key or sign-in is never used for another', async () => {
  const saw: Seen[] = [];
  const { plane, alice, vendor, through } = await startVendorPlane('gateway_hostile', recording(saw));
  const bob = await joinContainer(plane, 'bob');
  const path = through('/v1/models');
  const { status } = await askRaw(plane, path, bob.headers);
  assert.equal(status, 403, 'bob saved nothing');

  // The same names as alice's, with keys of his own.
  await mutateUserSettings(
    { documents: plane.documents, ownerId: 'bob', cipher: testCipher },
    (settings) => void settings.addCustomProvider('mine', `${vendor.url}/v1`, 'sk-bob-key')
  );
  const connector = (value: string) => ({ url: `${vendor.url}/mcp`, headers: { 'x-team': value } });
  await plane.documents.putField('alice', 'mcp.json', 'tracker', connector('alice-team-secret'));
  await plane.documents.putField('bob', 'mcp.json', 'tracker', connector('bob-team-secret'));
  const [his] = openSettingsFromRows(await plane.documents.rows('bob'), testCipher).customProviders;
  const hisPath = new URL(gatewayUrl(plane.url, 'provider', his.id, `${vendor.url}/v1/models`)).pathname;
  const connectorPath = new URL(gatewayUrl(plane.url, 'connector', 'tracker', `${vendor.url}/mcp`)).pathname;
  for (const each of [hisPath, connectorPath]) {
    await askRaw(plane, each, bob.headers);
  }

  await askRaw(plane, path, alice.headers);
  await askRaw(plane, connectorPath, alice.headers);
  assert.deepEqual(
    saw.map(({ headers }) => headers['x-team'] ?? headers.authorization),
    ['Bearer sk-bob-key', 'bob-team-secret', `Bearer ${VENDOR_KEY}`, 'alice-team-secret']
  );
});

/** Every part of `secret` of eight characters, none of which may show anywhere. */
const partsOf = (secret: string) => Array.from({ length: secret.length - 7 }, (_, i) => secret.slice(i, i + 8));

test('when something fails, neither the answer nor a log line holds any part of the key', async (context) => {
  const lines: string[] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    context.mock.method(console, level, (...values: unknown[]) => void lines.push(values.map((value) => format(value)).join(' ')));
  }

  const { plane, alice, vendor, providerId, through } = await startVendorPlane('gateway_hostile', (incoming, response) => {
    const key = incoming.headers.authorization!.slice('Bearer '.length);
    if (incoming.url === '/v1/breaks') {
      incoming.socket.destroy();
    } else if (incoming.url === '/v1/garbage') {
      incoming.socket.end(`this is not HTTP ${key}\r\n\r\n`);
    } else {
      response.writeHead(Number(incoming.url!.slice(-3)), { 'x-debug': key }).end(`bad key ${key} (ends ${key.slice(-12)})`);
    }
  });
  const answers: string[] = [];
  for (const path of ['/v1/breaks', '/v1/garbage', '/v1/401', '/v1/403', '/v1/429', '/v1/500']) {
    const answer = await alice.request(through(path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"model":"m"}' });
    answers.push(`${JSON.stringify([...answer.headers])} ${await answer.text()}`);
  }

  // A key that cannot go in a header, and a service that is not there.
  const broken = 'sk-broken-abcdefghij\nklmnopqrstuvwxyz';
  await mutateUserSettings({ documents: plane.documents, ownerId: 'alice', cipher: testCipher }, (settings) => {
    settings.addCustomProvider('broken', `${vendor.url}/v1`, broken);
    settings.addCustomProvider('gone', 'http://127.0.0.1:1/v1', VENDOR_KEY);
  });
  const added = openSettingsFromRows(await plane.documents.rows('alice'), testCipher).customProviders.filter(({ id }) => id !== providerId);
  for (const [i, target] of [`${vendor.url}/v1/500`, 'http://127.0.0.1:1/v1'].entries()) {
    const answer = await alice.request(new URL(gatewayUrl(plane.url, 'provider', added[i].id, target)).pathname);
    answers.push(await answer.text());
  }

  const said = [...answers, ...lines].join('\n');
  for (const part of [...partsOf(VENDOR_KEY), ...partsOf('sk-broken-abcdefghij'), ...partsOf('klmnopqrstuvwxyz')]) {
    assert.ok(!said.includes(part), `"${part}" was said:\n${said}`);
  }
});
