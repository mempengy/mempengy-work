import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, connect, type AddressInfo } from 'node:net';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostAllowed, proxyEnv, REGISTRY_HOSTS, RegistryProxy } from '../../src/main/sandbox/registry-proxy';
import { buildSeatbeltProfile } from '../../src/main/sandbox/seatbelt';
import { SandboxManager, scrubbedEnv } from '../../src/main/sandbox';

/** A server that answers "hello" to whatever connects, standing in for a registry. */
function echo() {
  const server = createServer((socket) => {
    socket.write('hello');

    return socket.end();
  });

  return new Promise<{ port: number; close: () => void }>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as AddressInfo).port, close: () => server.close() }))
  );
}

/** Asks the proxy for a tunnel to host:port and returns the first line of its answer plus what came through. */
function tunnel(proxyPort: number, target: string) {
  return new Promise<{ status: string; body: string }>((resolve) => {
    const socket = connect(proxyPort, '127.0.0.1', () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    let received = '';
    socket.on('data', (chunk) => (received += chunk));
    const done = () => resolve({ status: received.split('\r\n')[0], body: received.split('\r\n\r\n')[1] ?? '' });
    socket.on('end', () => {
      done();

      return socket.destroy();
    });
    socket.on('close', done);
    setTimeout(() => socket.destroy(), 1000);
  });
}

test('registry hosts match themselves and their subdomains, and nothing that only looks similar', () => {
  assert.ok(hostAllowed('registry.npmjs.org', REGISTRY_HOSTS));
  assert.ok(hostAllowed('Files.PythonHosted.org', REGISTRY_HOSTS));
  assert.ok(hostAllowed('foo.crates.io', REGISTRY_HOSTS));
  assert.ok(!hostAllowed('evil-registry.npmjs.org.example.com', REGISTRY_HOSTS));
  assert.ok(!hostAllowed('notpypi.org', REGISTRY_HOSTS));
  assert.ok(!hostAllowed('github.com', REGISTRY_HOSTS));
});

test('the proxy tunnels to an allowed host and port, and refuses a host, a port or a plain request outside the list', async () => {
  const up = await echo();
  const proxy = new RegistryProxy({ hosts: ['127.0.0.1'], ports: [up.port] });
  const port = await proxy.ready;
  try {
    const ok = await tunnel(port, `127.0.0.1:${up.port}`);
    assert.match(ok.status, /200/);
    assert.equal(ok.body, 'hello');
    const otherPort = await tunnel(port, `127.0.0.1:${up.port + 1}`);
    assert.match(otherPort.status, /403/);
    const otherHost = await tunnel(port, `example.com:${up.port}`);
    assert.match(otherHost.status, /403/);
    const plain = await new Promise<string>((resolve) => {
      const socket = connect(port, '127.0.0.1', () => socket.write('GET http://127.0.0.1/ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'));
      let received = '';
      socket.on('data', (chunk) => (received += chunk));
      socket.on('end', () => {
        resolve(received.split('\r\n')[0]);

        return socket.destroy();
      });
    });
    assert.match(plain, /403/);
  } finally {
    proxy.close();
    up.close();
  }
});

test('the sandbox profile lets a command reach the proxy port only, and only while network is off', () => {
  const base = { workspace: '/w', denyReadPaths: [] };
  assert.match(
    buildSeatbeltProfile({ ...base, network: false, registryPort: 4321 }, '/tmp/x'),
    /\(deny network\*\)[\s\S]*\(allow network-outbound \(remote ip "localhost:4321"\)\)/
  );
  assert.doesNotMatch(buildSeatbeltProfile({ ...base, network: false }, '/tmp/x'), /allow network-outbound/);
  assert.doesNotMatch(buildSeatbeltProfile({ ...base, network: true, registryPort: 4321 }, '/tmp/x'), /deny network/);
  assert.equal(proxyEnv(4321).HTTPS_PROXY, 'http://127.0.0.1:4321');
  assert.match(proxyEnv(4321).JAVA_TOOL_OPTIONS, /https\.proxyPort=4321/);
});

const sandbox = new SandboxManager();
test(
  'in the real sandbox with no network, a command reaches the proxy but not the network directly',
  { skip: !sandbox.isAvailable(), timeout: 30_000 },
  async () => {
    const up = await echo();
    const proxy = new RegistryProxy({ hosts: ['127.0.0.1'], ports: [up.port] });
    const manager = new SandboxManager({ registryProxy: proxy });
    const port = await manager.proxyReady;
    const ws = mkdtempSync(join(tmpdir(), 'rp-'));
    // Connect from inside the sandbox with node, directly and through the proxy tunnel.
    const script = `
    const net = require('net');
    const direct = new Promise((r) => { const s = net.connect(${up.port}, '127.0.0.1'); s.on('error', () => r('blocked')); s.on('data', () => r('open')); setTimeout(() => r('timeout'), 3000) });
    const viaProxy = new Promise((r) => { const s = net.connect(Number(new URL(process.env.HTTPS_PROXY).port), '127.0.0.1', () => s.write('CONNECT 127.0.0.1:${up.port} HTTP/1.1\\r\\n\\r\\n')); let d = ''; s.on('data', (x) => { d += x; if (d.includes('hello')) r('tunnel') }); s.on('error', () => r('proxy-blocked')); setTimeout(() => r('timeout'), 3000) });
    Promise.all([direct, viaProxy]).then((x) => console.log(x.join(',')));`;
    writeFileSync(join(ws, 'probe.js'), script);
    try {
      // The proxy address is given to the command by hand in both runs, so the second shows the sandbox, not the missing variable, doing the blocking.
      const run = (registries: boolean) =>
        manager.execute(
          {
            command: `${JSON.stringify(process.execPath)} probe.js`,
            cwd: ws,
            env: { ...scrubbedEnv(), HTTPS_PROXY: `http://127.0.0.1:${port}` },
            timeoutSec: 20
          },
          ws,
          { enabled: true, network: false, registries }
        );
      const proxied = await run(true);
      assert.equal(proxied.output.trim(), 'blocked,tunnel');
      const direct = await run(false);
      assert.match(direct.output.trim(), /^blocked,(proxy-blocked|timeout)/);
      assert.ok(port > 0);
    } finally {
      await manager.dispose();
      up.close();
    }
  }
);
