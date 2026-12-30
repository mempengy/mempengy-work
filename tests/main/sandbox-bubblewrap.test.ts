import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BubblewrapProvider, buildBubblewrapPlan, ContainerIsolatedProvider, RegistryProxy, SandboxManager, type SandboxPolicy } from '@mempengy/core/sandbox';

const provider = new BubblewrapProvider();
const isRealSandbox = provider.isAvailable();
const skipWithoutEngine = isRealSandbox ? false : `bubblewrap cannot start here: ${provider.unavailableReason()}`;

function folder(): string {
  return mkdtempSync(join(tmpdir(), 'bwrap-test-'));
}

function policyFor(workspace: string, more: Partial<SandboxPolicy> = {}): SandboxPolicy {
  return { workspace, network: false, denyReadPaths: [], ...more };
}

async function run(command: string, policy: SandboxPolicy) {
  return provider.execute({ command, cwd: policy.workspace, env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, timeoutSec: 20 }, policy);
}

test('the plan makes the workspace writable, then git data read-only again, then hides credentials, and cuts the network last', () => {
  const workspace = folder();
  mkdirSync(join(workspace, '.git'));
  mkdirSync(join(workspace, 'vendor', 'lib', '.git'), { recursive: true });
  mkdirSync(join(workspace, 'node_modules', 'pkg', '.git'), { recursive: true });
  const secrets = folder();
  const plan = buildBubblewrapPlan(policyFor(workspace, { denyReadPaths: [secrets, join(workspace, 'missing')] }), 'echo hi', '/tmp/own');
  const text = plan.args.join(' ');
  const writable = text.indexOf(`--bind ${workspace} ${workspace}`);
  const gitData = text.indexOf(`--ro-bind ${join(workspace, '.git')}`);

  assert.ok(writable > 0 && gitData > writable, 'the later mount wins');
  assert.ok(text.includes(`--ro-bind ${join(workspace, 'vendor', 'lib', '.git')}`), 'a submodule too');
  assert.ok(!text.includes('node_modules/pkg/.git'), 'not inside node_modules');
  assert.ok(text.indexOf(`--tmpfs ${secrets}`) > gitData, 'hidden paths are applied last');
  assert.ok(!text.includes('missing'), 'a path that is not there needs nothing');
  assert.ok(text.includes('--unshare-net'));
  assert.deepEqual(plan.args.slice(-3), ['/bin/sh', '-c', 'echo hi']);
  assert.ok(!buildBubblewrapPlan(policyFor(workspace, { network: true }), 'x', '/tmp/own').args.includes('--unshare-net'));
});

test('with the registry proxy, the command starts behind a relay and nothing else changes about the network', () => {
  const workspace = folder();
  const plan = buildBubblewrapPlan(
    policyFor(workspace, { registryPort: 4321, registrySocket: '/tmp/pengy-proxy-x/proxy.sock' }),
    'npm ci',
    '/tmp/own',
    '/usr/bin/node'
  );

  assert.ok(plan.args.includes('--unshare-net'));
  assert.equal(plan.env.TMPDIR, '/tmp/own');
  const start = plan.args.indexOf('/usr/bin/node');
  assert.deepEqual(plan.args.slice(start + 1, start + 2), ['-e']);
  assert.deepEqual(plan.args.slice(-5), ['4321', '/tmp/pengy-proxy-x/proxy.sock', '/bin/sh', '-c', 'npm ci']);
});

test('without bubblewrap the engine says why, and the manager refuses to run a sandboxed command', async () => {
  const missing = new BubblewrapProvider('/nonexistent/bwrap');
  const manager = new SandboxManager({ providers: [missing], registryProxy: new RegistryProxy() });

  assert.equal(missing.isAvailable(), false);
  const reason = process.platform === 'linux' ? /not installed/ : /Linux only/;
  assert.match(missing.unavailableReason() ?? '', reason);
  const result = await manager.execute({ command: 'echo hi', cwd: tmpdir(), env: {} }, tmpdir(), { enabled: true, network: false, engine: 'bubblewrap' });

  assert.equal(result.exitCode, 1);
  assert.match(result.output, /no sandbox engine \(bubblewrap\) is available/);
  assert.match(manager.unavailableReason('bubblewrap') ?? '', reason);
  await manager.dispose();
});

test('container isolation is on only when the administrator says so, and then runs commands as they are', async () => {
  assert.equal(new ContainerIsolatedProvider({}).isAvailable(), false);
  assert.equal(new ContainerIsolatedProvider({ PENGY_ISOLATION: 'yes' }).isAvailable(), false);
  assert.equal(new ContainerIsolatedProvider({ PENGY_ISOLATION: 'container' }).isAvailable(), true);
  assert.match(new ContainerIsolatedProvider({}).unavailableReason() ?? '', /PENGY_ISOLATION/);
  const ran = await new ContainerIsolatedProvider({ PENGY_ISOLATION: 'container' }).execute(
    { command: 'echo isolated; exit 4', cwd: tmpdir(), env: {} },
    policyFor(tmpdir())
  );

  assert.equal(ran.exitCode, 4);
  assert.match(ran.output, /isolated/);
  assert.equal(ran.sandboxed, true);
});

test('a command writes in the workspace and its own temp folder, and nowhere else', { skip: skipWithoutEngine }, async () => {
  const workspace = folder();
  const elsewhere = folder();
  const policy = policyFor(workspace);
  const inside = await run('echo kept > note.txt && echo scratch > "$TMPDIR/scratch.txt" && echo "$TMPDIR" > tmpdir.txt && cat note.txt', policy);
  const outside = await run(`echo no > ${elsewhere}/leak.txt`, policy);

  assert.equal(inside.exitCode, 0, inside.output);
  assert.equal(readFileSync(join(workspace, 'note.txt'), 'utf8'), 'kept\n');
  assert.equal(
    existsSync(join(readFileSync(join(workspace, 'tmpdir.txt'), 'utf8').trim(), 'scratch.txt')),
    false,
    'the temp folder is removed with the command'
  );
  assert.notEqual(outside.exitCode, 0);
  assert.equal(outside.blockedHint, 'filesystem');
  assert.equal(existsSync(join(elsewhere, 'leak.txt')), false);
  assert.equal(inside.sandboxed, true);
});

test('git data can be read but not changed, including in a submodule', { skip: skipWithoutEngine }, async () => {
  const workspace = folder();
  mkdirSync(join(workspace, '.git'));
  writeFileSync(join(workspace, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(workspace, 'sub', '.git'), { recursive: true });
  const policy = policyFor(workspace);
  const read = await run('cat .git/HEAD', policy);
  const change = await run('echo evil > .git/HEAD', policy);
  const hook = await run('mkdir -p .git/hooks && echo x > .git/hooks/pre-commit', policy);
  const nested = await run('echo evil > sub/.git/HEAD', policy);

  assert.match(read.output, /refs\/heads\/main/);
  assert.notEqual(change.exitCode, 0);
  assert.notEqual(hook.exitCode, 0);
  assert.notEqual(nested.exitCode, 0);
  assert.equal(readFileSync(join(workspace, '.git', 'HEAD'), 'utf8'), 'ref: refs/heads/main\n');
});

test('credential folders and files cannot be read', { skip: skipWithoutEngine }, async () => {
  const workspace = folder();
  const secrets = folder();
  writeFileSync(join(secrets, 'key'), 'top secret');
  const secretFile = join(workspace, '..', `secret-${Date.now()}.txt`);
  writeFileSync(secretFile, 'also secret');
  const policy = policyFor(workspace, { denyReadPaths: [secrets, secretFile] });
  const folderRead = await run(`cat ${secrets}/key; ls ${secrets} | wc -l`, policy);
  const fileRead = await run(`cat ${secretFile}`, policy);

  assert.ok(!folderRead.output.includes('top secret'));
  const hidden = await run(`cat ${secrets}/key`, policy);

  assert.notEqual(hidden.exitCode, 0);
  assert.equal(hidden.blockedHint, 'filesystem', 'the agent is told it is the sandbox, not a missing file');
  assert.ok(!fileRead.output.includes('also secret'));
  assert.equal(existsSync(join(secrets, 'key')), true, 'the real file is untouched');
});

test('the network is off unless the policy turns it on', { skip: skipWithoutEngine }, async () => {
  const server = createServer((socket) => socket.end('hello'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const reach = `node -e "require('net').connect(${port},'127.0.0.1').on('data',(d)=>{console.log(String(d));process.exit(0)}).on('error',()=>process.exit(3))"`;
  const workspace = folder();

  try {
    const closed = await run(reach, policyFor(workspace));
    const open = await run(reach, policyFor(workspace, { network: true }));

    assert.equal(closed.exitCode, 3, closed.output);
    assert.equal(open.exitCode, 0, open.output);
    assert.match(open.output, /hello/);
  } finally {
    server.close();
  }
});

test('registries are reachable through the relay and the proxy decides which hosts', { skip: skipWithoutEngine }, async () => {
  const echo = createServer((socket) => socket.end('from-registry'));
  await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
  const { port: echoPort } = echo.address() as { port: number };
  const proxy = new RegistryProxy({ hosts: ['127.0.0.1'], ports: [echoPort] });
  const proxyPort = await proxy.ready;
  for (let i = 0; i < 100 && !proxy.socketPath; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  assert.ok(proxy.socketPath, 'the proxy listens on a socket too');
  const connectThroughProxy = (target: string) =>
    `node -e "const s=require('net').connect(${proxyPort},'127.0.0.1',()=>s.write('CONNECT ${target} HTTP/1.1\\r\\nHost: x\\r\\n\\r\\n'));let t='';s.on('data',(d)=>{t+=d;if(t.includes('from-registry')||t.includes('403')){console.log(t);process.exit(0)}});s.on('error',()=>process.exit(4));setTimeout(()=>process.exit(5),5000)"`;
  const workspace = folder();
  const policy = policyFor(workspace, { registryPort: proxyPort, registrySocket: proxy.socketPath });

  try {
    const allowed = await run(connectThroughProxy(`127.0.0.1:${echoPort}`), policy);
    const refused = await run(connectThroughProxy('example.com:443'), policy);
    const direct = await run(
      `node -e "require('net').connect(${echoPort},'127.0.0.1').on('error',()=>process.exit(3)).on('data',()=>process.exit(0))"`,
      policy
    );
    const exit = await run('exit 7', policy);

    assert.match(allowed.output, /200 Connection Established/);
    assert.match(allowed.output, /from-registry/);
    assert.match(refused.output, /403/);
    assert.equal(direct.exitCode, 3, 'the relay is the only way out');
    assert.equal(exit.exitCode, 7, 'the relay passes the command’s status on');
  } finally {
    proxy.close();
    echo.close();
  }
});

test('a command that runs too long is ended with everything it started', { skip: skipWithoutEngine }, async () => {
  const workspace = folder();
  const marker = join(workspace, 'still-running');
  const policy = policyFor(workspace);
  const result = await provider.execute(
    { command: `(sleep 3; touch ${marker}) & sleep 30`, cwd: workspace, env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, timeoutSec: 1 },
    policy
  );
  await new Promise((resolve) => setTimeout(resolve, 3500));

  assert.equal(result.exitCode, null);
  assert.match(result.output, /timed out/);
  assert.equal(existsSync(marker), false, 'the background process died with the sandbox');
});

test('the manager picks bubblewrap on Linux for the automatic engine', { skip: skipWithoutEngine }, async () => {
  const manager = new SandboxManager({ registryProxy: new RegistryProxy() });
  const workspace = folder();
  const result = await manager.execute({ command: 'echo hi', cwd: workspace, env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } }, workspace, {
    enabled: true,
    network: false
  });

  assert.match(result.output, /hi/);
  assert.equal(result.sandboxed, true);
  assert.equal(manager.availableLabel(), 'Linux bubblewrap');
  await manager.dispose();
});
