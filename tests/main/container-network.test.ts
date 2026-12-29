// Which addresses a container's requests may reach: internal ones are refused however they are written, the address checked is the one
// connected to, and the operator's list and proxy are read at one place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readAddressPolicy } from '@mempengy/core/container/control/environment';
import { checkTarget, isInternalAddress } from '@mempengy/core/container/control/network';
import { createSignInFetch } from '@mempengy/core/container/control/outbound';
import { listen } from '../support/control-plane';
import { createOutgoingProxy } from '@mempengy/server/outgoing-proxy';
import { request } from 'node:http';

test('the outgoing proxy refuses internal destinations even on the operator list and checks the full DNS answer', async (context) => {
  const proxy = createOutgoingProxy('mixed.example,127.0.0.1', async () => ['93.184.216.34', '10.0.0.1']);
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
  context.after(() => proxy.close());
  const port = (proxy.address() as { port: number }).port;
  for (const [method, path] of [
    ['GET', 'http://127.0.0.1/'],
    ['CONNECT', 'mixed.example:443'],
    ['CONNECT', 'other.example:443'],
    ['CONNECT', 'mixed.example:22']
  ]) {
    const status = await new Promise<number | undefined>((done, fail) => {
      const outgoing = request({ host: '127.0.0.1', port, method, path }, (response) => {
        response.resume();
        done(response.statusCode);
      });
      outgoing.on('connect', (response, socket) => {
        socket.destroy();
        done(response.statusCode);
      });
      outgoing.on('error', fail);
      outgoing.end();
    });
    assert.equal(status, 403, path);
  }
});

const INTERNAL: Record<string, string[]> = {
  loopback: ['127.0.0.1', '127.255.0.9', '::1'],
  'this host': ['0.0.0.0', '0.1.2.3', '::'],
  private: ['10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1'],
  'link-local': ['169.254.169.254', 'fe80::1', 'fe80::1%eth0'],
  'unique local': ['fc00::1', 'fd12:3456::1'],
  'carrier-grade': ['100.64.0.1', '100.127.255.254'],
  multicast: ['224.0.0.1', '239.255.255.250', 'ff02::1'],
  'IPv4 inside IPv6': ['::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:0:a00:1', '::127.0.0.1', '2002:a00:1::1'],
  NAT64: ['64:ff9b::a00:1', '64:ff9b::5db8:d822', '64:ff9b:1::1'],
  'not an address': ['', 'example.com', '999.1.1.1']
};

for (const [kind, addresses] of Object.entries(INTERNAL)) {
  test(`${kind} addresses are refused`, async () => {
    for (const address of addresses) {
      assert.ok(isInternalAddress(address), address);
      await assert.rejects(checkTarget(new URL('http://name.example/'), { allowedInternalHosts: [], resolve: async () => [address] }), address);
    }
  });
}

test('public addresses pass', () => {
  for (const address of ['93.184.216.34', '100.63.0.1', '100.128.0.1', '172.32.0.1', '2606:4700::1111', '::ffff:93.184.216.34']) {
    assert.ok(!isInternalAddress(address), address);
  }
});

test('a name that resolves to a public and an internal address is refused', async () => {
  for (const addresses of [
    ['93.184.216.34', '10.0.0.1'],
    ['10.0.0.1', '93.184.216.34'],
    ['2606:4700::1111', '::1']
  ]) {
    await assert.rejects(checkTarget(new URL('https://both.example/'), { allowedInternalHosts: [], resolve: async () => addresses }), /internal address/);
  }
});

test('numbers in other writings are the addresses they stand for', async () => {
  for (const url of ['http://2130706433/', 'http://0x7f000001/', 'http://127.1/', 'http://0177.0.0.1/', 'http://[0:0:0:0:0:ffff:127.0.0.1]/']) {
    await assert.rejects(checkTarget(new URL(url), { allowedInternalHosts: [] }), /internal address/, url);
  }
});

test('the operator’s list allows a host, or a host on one port, and nothing beside it', async () => {
  const resolve = async () => ['10.0.0.5'];
  const allowed = (url: string, list: string) => checkTarget(new URL(url), { allowedInternalHosts: list.split(','), resolve });
  await allowed('http://ollama.internal:11434/', 'ollama.internal');
  await allowed('http://ollama.internal:11434/', 'ollama.internal:11434');
  await allowed('https://git.internal/', 'git.internal:443');
  await assert.rejects(allowed('http://ollama.internal:22/', 'ollama.internal:11434'));
  await assert.rejects(allowed('http://other.internal/', 'ollama.internal'));
  await assert.rejects(allowed('http://ollama.internal./', 'ollama.internal'));
});

test('the connection goes to the address that was checked, though the name answers otherwise the second time', async () => {
  const seen: string[] = [];
  const server = await listen((incoming, response) => {
    seen.push(incoming.headers.host!);
    response.end('here');
  });
  const port = new URL(server.url).port;
  let lookups = 0;
  // The name does not exist: only the checked address can reach the server.
  const send = createSignInFetch({
    allowedInternalHosts: ['rebound.invalid'],
    resolve: async () => (lookups++ ? ['10.255.255.1'] : ['127.0.0.1'])
  });
  const answer = await send(`http://rebound.invalid:${port}/`);
  assert.equal(await answer.text(), 'here');
  assert.equal(lookups, 1);
  assert.deepEqual(seen, [`rebound.invalid:${port}`]);
});

test('a redirect of a sign-in’s read is checked like the first address, and one of a request with a body is given back', async () => {
  const seen: string[] = [];
  const server = await listen((incoming, response) => {
    seen.push(`${incoming.method} ${incoming.url}`);
    response.writeHead(302, { location: 'http://169.254.169.254/latest' }).end();
  });
  const send = createSignInFetch({ allowedInternalHosts: [new URL(server.url).host] });
  await assert.rejects(send(`${server.url}/read`), /internal address/);
  const answer = await send(`${server.url}/token`, { method: 'POST', body: 'grant_type=x' });
  assert.equal(answer.status, 302);
  assert.deepEqual(seen, ['GET /read', 'POST /token']);
});

test('the operator’s environment is read at one place, and a proxy that would look names up itself is refused', () => {
  assert.deepEqual(readAddressPolicy({ PENGY_ALLOWED_INTERNAL_HOSTS: ' Ollama.internal:11434 , ,git.corp' }).allowedInternalHosts, [
    'ollama.internal:11434',
    'git.corp'
  ]);
  // Node ignores the variables unless told to use them, as today's server does.
  assert.deepEqual(readAddressPolicy({ HTTPS_PROXY: 'http://proxy:3128' }).allowedInternalHosts, []);
  assert.throws(() => readAddressPolicy({ HTTPS_PROXY: 'http://proxy:3128', NODE_USE_ENV_PROXY: '1' }), /cannot be used with an outgoing proxy/);
  assert.throws(() => readAddressPolicy({ http_proxy: 'http://proxy:3128', NODE_OPTIONS: '--use-env-proxy' }), /outgoing proxy/);
});
