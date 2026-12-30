import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserAccess } from '@mempengy/features/browser/server/access';
import { isLocalHost, loopbackPort, parseWebAddress } from '@mempengy/features/browser/server/address';
import { BrowserFiles } from '@mempengy/features/browser/server/files';
import { isNavigationAllowed, isRequestAllowed } from '@mempengy/features/browser/server/guard';
import { JobManager } from '@mempengy/core/jobs';
import { listProcListeners, parseListeners, parseProcNetTcp, parseProcProcessGroup, portsOwnedBy } from '@mempengy/core/listening-ports';
import { buildSeatbeltProfile, detectBlockedHint, SandboxManager, SeatbeltProvider } from '@mempengy/core/sandbox';
import { interruptFor } from '@mempengy/core/agent/permissions';
import { NetworkApprovals, rememberForChat } from '@mempengy/core/agent/network-approvals';
import { commandAllowed } from '@mempengy/shared/command-allow';
import type { PermissionMode } from '@mempengy/shared/events';

const access = (over: Partial<BrowserAccess> = {}): BrowserAccess => ({
  listeningPorts: async (threadId) => new Set(threadId === 'mine' ? [3000] : [4000]),
  isOffline: () => false,
  rootsOf: () => [],
  deniedPaths: [],
  ...over
});

test('local hosts are recognised in the forms a URL can take', () => {
  for (const host of ['localhost', 'app.localhost', 'localhost.', '127.0.0.1', '10.1.2.3', '192.168.0.1', '[::1]', '[::]', '[fe80::1]', 'printer.local']) {
    assert.equal(isLocalHost(host), true, host);
  }

  assert.equal(isLocalHost(new URL('http://2130706433').hostname), true);
  assert.equal(isLocalHost('example.com'), false);
  assert.equal(isLocalHost('localhost.example.com'), false);
  assert.equal(loopbackPort(new URL('http://192.168.0.1:3000')), null);
  assert.equal(loopbackPort(new URL('ws://localhost:3000')), 3000);
  assert.equal(parseWebAddress('localhost:3000/a').href, 'http://localhost:3000/a');
  assert.equal(parseWebAddress('example.com').protocol, 'https:');
  assert.throws(() => parseWebAddress('file:///etc/passwd'));
});

const ask = (url: string, over: { pages?: string[]; threadId?: string; isTopLevel?: boolean; offline?: boolean } = {}) =>
  isRequestAllowed(
    { url, pages: over.pages ?? [], threadId: 'threadId' in over ? over.threadId : 'mine', isTopLevel: over.isTopLevel ?? false },
    access({ isOffline: () => !!over.offline })
  );

test('only the ports of the chat itself are reached', async () => {
  assert.equal(await ask('http://localhost:3000/', { isTopLevel: true }), true);
  assert.equal(await ask('http://127.0.0.1:3000/a.js', { pages: ['http://localhost:3000/'] }), true);
  assert.equal(await ask('http://localhost:4000/', { isTopLevel: true }), false, "another chat's server");
  assert.equal(await ask('http://localhost:5432/', { isTopLevel: true }), false, 'a service no job started');
  assert.equal(await ask('http://192.168.0.1:3000/', { isTopLevel: true }), false);
  assert.equal(await ask('http://localhost:3000/', { threadId: undefined }), false, 'a request of no tab');
  assert.equal(await ask('file:///etc/passwd'), false);
});

test('a public page may not load or post to a local server', async () => {
  assert.equal(await ask('http://localhost:3000/api', { pages: ['https://example.com/'] }), false);
  assert.equal(await ask('http://localhost:3000/api', { pages: ['http://localhost:3000/', 'https://ads.example.com/'] }), false, 'a public frame');
  assert.equal(await ask('https://cdn.example.com/a.js', { pages: ['https://example.com/'] }), true);
});

test('a local page of an offline chat stays on this machine', async () => {
  const pages = ['http://localhost:3000/'];
  assert.equal(await ask('https://evil.example.com/?secret', { pages, offline: true }), false);
  assert.equal(await ask('https://cdn.example.com/a.js', { pages: ['com.mempengy.work.file://token/a.html'], offline: true }), false);
  assert.equal(await ask('https://cdn.example.com/a.js', { pages }), true);
  assert.equal(await ask('https://example.com/', { pages, offline: true, isTopLevel: true }), true, 'where the app sends the tab');
  assert.equal(isNavigationAllowed(pages[0], 'https://example.com/', 'mine', access({ isOffline: () => true })), false, 'where the page sends it');
  assert.equal(isNavigationAllowed(pages[0], 'https://example.com/', 'mine', access()), true);
});

function folder() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pengy-files-')));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'pengy-outside-')));
  writeFileSync(join(outside, 'secret.txt'), 'secret');
  mkdirSync(join(root, 'slides'));
  writeFileSync(join(root, 'slides', 'index.html'), '<h1>Slides</h1>');
  writeFileSync(join(root, '.env'), 'KEY=1');
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, '.git', 'config'), '[core]');
  symlinkSync(join(outside, 'secret.txt'), join(root, 'link.txt'));

  return { root, outside };
}

test('files of the chat folders are served, and nothing else', async () => {
  const { root, outside } = folder();
  const files = new BrowserFiles(access({ rootsOf: () => [root] }));
  const page = (await files.addressOf('mine', 'slides/index.html'))!;
  assert.equal(page.protocol, 'com.mempengy.work.file:');
  assert.equal(await files.respond(page.href).text(), '<h1>Slides</h1>');
  assert.equal(await files.respond(new URL('/slides/', page).href).text(), '<h1>Slides</h1>', 'a folder shows its page');
  assert.equal((await files.addressOf('mine', 'slides'))!.pathname, '/slides/');
  assert.equal((await files.addressOf('mine', join(root, 'slides', 'index.html')))!.href, page.href);
  assert.equal((await files.addressOf('mine', `file://${join(root, 'slides', 'index.html')}#2`))!.href, `${page.href}#2`);
  assert.equal(files.displayAddress(page.href), `file://${join(root, 'slides', 'index.html')}`);
  assert.equal(await files.addressOf('mine', 'example.com'), null);
  assert.equal(await files.addressOf('mine', 'localhost:3000'), null);

  for (const name of ['.env', '.git/config', 'link.txt', '%2e%2e/secret.txt', '..%2F..%2Fetc%2Fpasswd']) {
    assert.equal(files.respond(new URL(name, new URL('/', page)).href).status, 404, name);
  }

  await assert.rejects(files.addressOf('mine', '.env'), /secrets/);
  await assert.rejects(files.addressOf('mine', join(outside, 'secret.txt')));
  await assert.rejects(files.addressOf('mine', './link.txt'));
  await assert.rejects(files.addressOf('theirs', page.href), "another chat's address");

  const hidden = new BrowserFiles(access({ rootsOf: () => [root], deniedPaths: [join(root, 'slides')] }));
  await assert.rejects(hidden.addressOf('mine', 'slides/index.html'));
});

test('a port is owned only when every listener on it is', () => {
  const listeners = parseListeners('p10\ng10\nf3\nn127.0.0.1:3000\nf4\nn[::1]:5000\np20\ng20\nf5\nn*:5000\n');
  assert.deepEqual([...portsOwnedBy(listeners, new Set([10]))], [3000]);
});

test('Linux /proc tables resolve listening ports and process groups without lsof', async () => {
  const tcpTable = [
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    '   0: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 10001 1 0',
    '   1: 0100007F:1388 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 10002 1 0',
    '   2: 0100007F:1770 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1001        0 10003 1 0',
    '   3: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 10004 1 0'
  ].join('\n');
  const tcp6Table = [
    '  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    '   0: 00000000000000000000000001000000:0FA0 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 20001 1 0',
    '   1: 00000000000000000000000000000000:1388 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 20002 1 0'
  ].join('\n');

  assert.deepEqual(
    [...parseProcNetTcp(tcpTable)],
    [
      ['10001', 3000],
      ['10002', 5000],
      ['10004', 8080]
    ]
  );
  assert.equal(parseProcProcessGroup('42 (node) S 1 42 42 0 -1'), 42);
  assert.equal(parseProcProcessGroup('99 (my (web) server) S 1 77 77 0 -1'), 77);

  const procRoot = realpathSync(mkdtempSync(join(tmpdir(), 'pengy-proc-')));
  mkdirSync(join(procRoot, 'net'));
  writeFileSync(join(procRoot, 'net', 'tcp'), tcpTable);
  writeFileSync(join(procRoot, 'net', 'tcp6'), tcp6Table);

  // Job process group 42 owns port 3000 (IPv4), port 4000 (IPv6), and shares port 5000 with group 88.
  mkdirSync(join(procRoot, '42', 'fd'), { recursive: true });
  writeFileSync(join(procRoot, '42', 'stat'), '42 (node) S 1 42 42 0 -1\n');
  symlinkSync('socket:[10001]', join(procRoot, '42', 'fd', '3'));
  symlinkSync('socket:[10002]', join(procRoot, '42', 'fd', '4'));
  symlinkSync('socket:[20001]', join(procRoot, '42', 'fd', '5'));

  mkdirSync(join(procRoot, '88', 'fd'), { recursive: true });
  writeFileSync(join(procRoot, '88', 'stat'), '88 (other (svc)) S 1 88 88 0 -1\n');
  symlinkSync('socket:[20002]', join(procRoot, '88', 'fd', '3'));

  // Inode 10004 (port 8080) has no readable fd entry (e.g. owned by root) and must remain unowned.
  const listeners = await listProcListeners(procRoot);
  assert.deepEqual(
    [...portsOwnedBy(listeners, new Set([42]))].sort((first, second) => first - second),
    [3000, 4000]
  );
  assert.equal(portsOwnedBy(listeners, new Set([42])).has(5000), false, 'shared port is excluded');
  assert.equal(portsOwnedBy(listeners, new Set([42])).has(8080), false, 'unmatched listener is excluded');
});

test('listening is allowed by the profile only when asked for', () => {
  const base = { workspace: '/tmp', denyReadPaths: [], network: false };
  assert.match(buildSeatbeltProfile({ ...base, listen: true }, '/tmp/x'), /allow network-inbound/);
  assert.doesNotMatch(buildSeatbeltProfile({ ...base, listen: true }, '/tmp/x'), /network-outbound/);
  // Only the sandbox temp dir's unix sockets are open without `listen`; no address of this machine is.
  assert.doesNotMatch(buildSeatbeltProfile(base, '/tmp/x'), /allow network[^\n]*local ip/);
  assert.equal(detectBlockedHint('Error: listen EPERM: operation not permitted 127.0.0.1:3000', 1, base), 'listen');
  assert.equal(detectBlockedHint('self.socket.bind(address)\nPermissionError: [Errno 1] Operation not permitted', 1, base), 'listen');
});

const asks = (mode: PermissionMode, args: object, approvals = new NetworkApprovals()) => {
  const review = interruptFor(mode, { networkApprovals: approvals, allowed: () => ['npm run dev'] }).bash_start;
  if (!review) {
    return false;
  }

  return review.when?.({ toolCall: { id: 'c1', args }, runtime: { configurable: { thread_id: 't1' } } }) ?? true;
};

test('starting a server asks in every mode but auto, allowlisted or not', () => {
  const server = { command: 'npm run dev', listen: true };
  assert.equal(asks('ask', server), true);
  assert.equal(asks('ask', { command: 'npm run dev' }), false);
  assert.equal(asks('edits', server), true);
  assert.equal(asks('auto', server), false);
  assert.equal(commandAllowed('bash_start', server, ['npm run dev']), false);
});

test('a yes to servers for the chat does not give it the network', () => {
  const approvals = new NetworkApprovals();
  const request = { call: { args: { command: 'npm run dev', listen: true } } };
  rememberForChat(approvals, { threadId: 't2', requests: [request], decisions: [{ type: 'approve', scope: 'chat' }] });
  assert.equal(approvals.canListen('t2'), true);
  assert.equal(approvals.isAllowed('t2'), false);
  rememberForChat(approvals, {
    threadId: 't2',
    requests: [request],
    decisions: [{ type: 'edit', args: { ...request.call.args, network: true }, scope: 'chat' }]
  });
  assert.equal(approvals.isAllowed('t2'), true);
  approvals.forget('t2');
  assert.equal(approvals.canListen('t2'), false);
});

const listenOutsideAJob = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
    server.unref();
  });

async function until(done: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 100 && !(await done()); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test('a sandboxed job listens only with the flag, and its port is its chat’s', { skip: !new SeatbeltProvider().isAvailable() }, async () => {
  const jobs = new JobManager(() => {}, new SandboxManager());
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'pengy-listen-')));
  const command = `"${process.execPath}" -e "require('net').createServer().listen(0, '127.0.0.1', () => console.log('up'))"`;
  try {
    const refused = jobs.start('t1', workspace, command);
    await until(() => jobs.get(refused.id)!.status !== 'running');
    assert.equal(jobs.isListenBlocked(refused.id), true);

    const server = jobs.start('t1', workspace, command, { call: { listen: true } });
    await until(async () => {
      const found = await jobs.listeningPorts('t1');

      return found.size > 0;
    });
    const ports = await jobs.listeningPorts('t1');
    assert.equal(ports.size, 1);
    assert.equal(ports.has(await listenOutsideAJob()), false, 'a listener of this process is not the job’s');
    const otherChat = await jobs.listeningPorts('t2');
    assert.equal(otherChat.size, 0);

    jobs.kill(server.id);
    await until(() => jobs.get(server.id)!.status !== 'running');
    const afterKill = await jobs.listeningPorts('t1');
    assert.equal(afterKill.size, 0);
  } finally {
    jobs.killAll();
  }
});
