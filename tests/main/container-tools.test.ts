// Git, `gh`, skills and plugins in a container, against the stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import yazl from 'yazl';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { StateFile } from '@mempengy/core/plugins/records';
import { runWithCallSignal } from '@mempengy/core/call-signal';
import { McpManager } from '@mempengy/core/agent/mcp';
import { connectorServers } from '@mempengy/core/container/runtime/extensions';
import { ArchiveSync, packFolder, unpackArchive } from '@mempengy/core/container/runtime/archives';
import { createClients } from '@mempengy/core/container/runtime/data';
import { openCommandEnvironment } from '@mempengy/core/container/runtime/environment';
import { proxyEnvironment } from '@mempengy/core/container/runtime/git';
import { ControlSession } from '@mempengy/core/container/runtime/session';
import { gitExec, gitRaw, AS_CONFIGURED_ENV } from '@mempengy/core/git';
import { runInThread } from '@mempengy/core/agent/providers/thread-context';
import { SandboxManager, scrubbedEnv } from '@mempengy/core/sandbox';
import { startControl } from '../support/container-control';

const HOST = 'git.example.test';
const run = promisify(execFile);

async function setUp(context: { after(hook: () => unknown): void }) {
  const control = await startControl();
  const dir = mkdtempSync(join(tmpdir(), 'tools-'));
  context.after(async () => {
    await control.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const session = await ControlSession.join(control.url, control.startContainer('ada'), 'test');

  return { control, session, dir };
}

/** A command as the shell tool runs one: with the scrubbed environment only. */
const command = (cwd: string, script: string) => run('bash', ['-c', script], { cwd, env: scrubbedEnv() });

test('commands and our own git calls go through the control plane, and people are shown the real address', async (context) => {
  const { control, session, dir } = await setUp(context);
  const bare = control.createRepository(HOST, 'team/app.git', { 'readme.md': 'hello\n' });
  const environment = openCommandEnvironment(session, { dataDir: dir, hosts: () => [HOST], approvalsOf: (chatId) => [chatId, 'chat-starter'] });
  context.after(() => environment.close());

  await runInThread('chat-3', () =>
    command(
      dir,
      `git clone -q git@${HOST}:team/app.git app && cd app && echo more >> readme.md && git -c user.name=A -c user.email=a@b.test commit -qam more && git push -q origin main`
    )
  );
  const pushed = await run('git', ['log', '--format=%s', 'main'], { cwd: bare });
  assert.equal(pushed.stdout.split('\n')[0], 'more');
  assert.ok(control.log.git.every((entry) => entry.authorization === `Bearer ${session.credential}`));
  const app = join(dir, 'app');
  assert.equal(readFileSync(join(app, '.git', 'config'), 'utf8').includes(session.credential), false, 'no repository holds the credential');
  assert.match(await gitRaw(app, ['ls-remote', 'origin']), /refs\/heads\/main/);
  const shown = await gitExec(app, ['remote', 'get-url', 'origin'], { env: AS_CONFIGURED_ENV });
  assert.equal(shown.stdout.trim(), `git@${HOST}:team/app.git`);
  const listed = await command(app, 'git config --list');
  assert.ok(!listed.stdout.includes('PENGY_JOIN_TOKEN'));
});

test('the operator’s outgoing proxy is set for programs, and the control plane is reached directly', () => {
  assert.deepEqual(proxyEnvironment(undefined, 'http://hub.test'), {});
  const environment = proxyEnvironment('http://proxy.test:3128', 'https://hub.test:8443');
  assert.equal(environment.HTTPS_PROXY, 'http://proxy.test:3128');
  assert.equal(environment.NODE_USE_ENV_PROXY, '1');
  assert.ok(environment.NO_PROXY.split(',').includes('hub.test'));
});

test('gh’s socket passes requests to the gateway for the hosts that are served, and no others', async (context) => {
  const { control, session, dir } = await setUp(context);
  const api = createServer((incoming, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ path: incoming.url, token: incoming.headers.authorization }));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  context.after(() => api.close());
  control.upstreams.set('https://api.github.com', {
    target: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
    headers: { authorization: 'token the-account' }
  });
  const environment = openCommandEnvironment(session, { dataDir: dir, hosts: () => ['github.com'], approvalsOf: (chatId) => [chatId] });
  context.after(() => environment.close());
  const socket = join(dir, 'gh.sock');
  assert.match(readFileSync(join(scrubbedEnv().GH_CONFIG_DIR, 'config.yml'), 'utf8'), /http_unix_socket/);

  const ask = (host: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const sent = request({ socketPath: socket, path: '/user', headers: { host, authorization: 'token pengy-gateway' } }, (response) => {
        let body = '';
        response.on('data', (chunk) => (body += chunk));
        response.on('end', () => resolve({ status: response.statusCode!, body }));
      });
      sent.on('error', reject);
      sent.end();
    });
  const answer = await ask('api.github.com');
  assert.deepEqual(JSON.parse(answer.body), { path: '/user', token: 'token the-account' });
  assert.equal(control.log.gateway.at(-1)!.kind, 'git-account');
  assert.equal(control.log.gateway.at(-1)!.id, 'github.com');
  const refused = await ask('internal.example.test');
  assert.equal(refused.status, 403);
});

const zipOf = async (entries: { path: string; content: string; mode?: number }[]) => {
  const zip = new yazl.ZipFile();
  for (const { path, content, mode } of entries) {
    zip.addBuffer(Buffer.from(content), path, mode ? { mode } : {});
  }

  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) {
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks);
};

test('an archive cannot write outside its folder, hold a link or be too large', async (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'unpack-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  // yazl refuses such a name itself, so it is put in by changing the bytes of a harmless one of the same length.
  const harmless = await zipOf([{ path: 'aa/escaped', content: 'x' }]);
  const outside = Buffer.from(harmless.toString('latin1').replaceAll('aa/escaped', '../escaped'), 'latin1');
  await assert.rejects(unpackArchive(outside, join(dir, 'one', 'into')));
  assert.ok(!existsSync(join(dir, 'one', 'escaped')));
  await assert.rejects(unpackArchive(await zipOf([{ path: 'link', content: '/etc/passwd', mode: 0o120777 }]), join(dir, 'two')), /not allowed/);
  const large = await zipOf([{ path: 'large', content: 'x'.repeat(2000) }]);
  await assert.rejects(unpackArchive(large, join(dir, 'three'), { bytes: 10_000, unpackedBytes: 1000, files: 10 }), /too large/);
});

test('skills are fetched by hash, those the agent makes or removes are sent back, and a wrong archive is left out', async (context) => {
  const { control, session, dir } = await setUp(context);
  const folders = { skills: join(dir, 'skills'), plugins: join(dir, 'plugins') };
  const source = join(dir, 'source');
  mkdirSync(source);
  writeFileSync(join(source, 'SKILL.md'), '# Listed\n');
  const { container } = createClients(session);
  const { hash } = await container.setup.putSkill('listed', await packFolder(source));
  control.archives.set('b'.repeat(64), await packFolder(source));
  const sync = new ArchiveSync(session, container, folders);
  const listed = () => control.setup('ada').archives;
  await sync.apply([...listed(), { kind: 'skill', name: 'forged', hash: 'b'.repeat(64), isEnabled: true }]);
  assert.equal(readFileSync(join(folders.skills, 'listed', 'SKILL.md'), 'utf8'), '# Listed\n');
  assert.ok(!existsSync(join(folders.skills, 'forged')), 'its content is not what the hash names');

  await sync.sendChanges();
  assert.equal(listed()[0].hash, hash, 'nothing changed, so nothing is sent');
  mkdirSync(join(folders.skills, 'made'));
  writeFileSync(join(folders.skills, 'made', 'SKILL.md'), '# Made by the agent\n');
  rmSync(join(folders.skills, 'listed'), { recursive: true });
  await sync.sendChanges();
  assert.deepEqual(
    listed().map(({ name }) => name),
    ['made']
  );

  await sync.apply([]);
  assert.ok(!existsSync(join(folders.skills, 'listed')));
});

test('a skill installed from GitHub here is kept with where it came from, and is there again in the next container', async (context) => {
  const { control, session, dir } = await setUp(context);
  const { container } = createClients(session);
  const open = (disk: string) => {
    const folders = { skills: join(dir, disk, 'skills'), plugins: join(dir, disk, 'plugins') };

    return { folders, sync: new ArchiveSync(session, container, folders) };
  };

  const source = { repo: 'acme/skills', ref: 'main', fingerprint: 'x', installedAt: 1 };
  const here = open('one');
  await here.sync.apply([]);
  const skill = join(here.folders.skills, 'github', 'deploy');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), '# From GitHub\n');
  writeFileSync(join(here.folders.skills, 'github-sources.json'), JSON.stringify({ deploy: source }));
  await here.sync.sendChanges();
  const kept = () => control.setup('ada').archives.map(({ kind, name }) => `${kind}/${name}`);
  assert.deepEqual(kept(), ['githubSkill/deploy']);

  const next = open('two');
  await next.sync.apply(control.setup('ada').archives);
  assert.equal(readFileSync(join(next.folders.skills, 'github', 'deploy', 'SKILL.md'), 'utf8'), '# From GitHub\n');
  assert.deepEqual(JSON.parse(readFileSync(join(next.folders.skills, 'github-sources.json'), 'utf8')), { deploy: source });
  const sent = control.log.operations.length;
  await next.sync.sendChanges();
  assert.equal(control.log.operations.length, sent, 'nothing changed, so nothing is sent');
  rmSync(join(next.folders.skills, 'github', 'deploy'), { recursive: true });
  await next.sync.sendChanges();
  assert.deepEqual(kept(), []);
});

const CONNECTOR = `
  const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
  const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
  const server = new McpServer({ name: 'here', version: '1' });
  server.tool('given', async () => ({ content: [{ type: 'text', text: process.env.GIVEN + ' ' + (process.env.PENGY_JOIN_TOKEN ?? 'no token') }] }));
  server.connect(new StdioServerTransport());
`;

test('a command connector runs here with its values, and an HTTP one is reached through the gateway', async (context) => {
  const { control, session, dir } = await setUp(context);
  const api = createServer(async (incoming, response) => {
    const server = new McpServer({ name: 'there', version: '1' });
    server.tool('whoami', async () => ({ content: [{ type: 'text', text: String(incoming.headers.authorization) }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(incoming, response);
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  control.upstreams.set('https://mcp.example.test', {
    target: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
    headers: { authorization: 'Bearer the-connector-key' }
  });
  const mcp = new McpManager(join(dir, 'mcp.json'), {
    canRunCommands: true,
    servers: () =>
      connectorServers(session, [
        {
          id: 'local',
          name: 'local',
          kind: 'command',
          command: process.execPath,
          args: ['-e', CONNECTOR],
          env: { GIVEN: 'a value', NODE_PATH: join(import.meta.dirname, '../../node_modules') },
          isEnabled: true
        },
        { id: 'remote', name: 'remote', kind: 'http', url: 'https://mcp.example.test/mcp', isEnabled: true }
      ])
  });
  context.after(async () => {
    await mcp.close();
    api.closeAllConnections();
    api.close();
  });
  const tools = await mcp.tools();
  assert.deepEqual(
    mcp.status.map(({ server, ok, error }) => [server, ok, error]),
    [
      ['local', true, undefined],
      ['remote', true, undefined]
    ]
  );
  const answerOf = async (name: string) => JSON.stringify(await tools.find((tool) => tool.name.endsWith(name))!.invoke({}));
  assert.match(await answerOf('given'), /a value no token/);
  assert.match(await answerOf('whoami'), /Bearer the-connector-key/);
  assert.equal(control.log.gateway.at(-1)!.kind, 'connector');
  assert.equal(control.log.gateway.at(-1)!.headers.authorization, `Bearer ${session.credential}`);
});

test('plugins and marketplaces installed here are kept, come back in the next container and are removed with their folders', async (context) => {
  const { control, session, dir } = await setUp(context);
  const { container } = createClients(session);
  const open = (disk: string) => {
    const folders = { skills: join(dir, disk, 'skills'), plugins: join(dir, disk, 'plugins') };

    return { folders, sync: new ArchiveSync(session, container, folders) };
  };

  const stateOf = (plugins: string) => JSON.parse(readFileSync(join(plugins, 'state.json'), 'utf8')) as StateFile;
  const here = open('one');
  const marketplace = { name: 'shop', source: { type: 'github' as const, repo: 'team/shop' }, addedAt: 1, updatedAt: 1 };
  const installed = { key: 'tool@shop', name: 'tool', marketplace: 'shop', folder: 'shop__tool', enabled: true, installedAt: 1, skills: [] };
  await here.sync.apply([]);
  const { plugins } = here.folders;
  mkdirSync(join(plugins, 'marketplaces', 'shop', 'repo'), { recursive: true });
  writeFileSync(join(plugins, 'marketplaces', 'shop', 'marketplace.json'), '{"name":"shop","plugins":[]}');
  writeFileSync(join(plugins, 'marketplaces', 'shop', 'repo', 'file'), 'of the repository');
  mkdirSync(join(plugins, 'installed', 'shop__tool'), { recursive: true });
  writeFileSync(join(plugins, 'installed', 'shop__tool', 'tool.txt'), 'the plugin');
  writeFileSync(join(plugins, 'state.json'), JSON.stringify({ marketplaces: [marketplace], installed: [installed], addedBuiltins: ['team/shop'] }));
  await here.sync.sendChanges();
  assert.deepEqual(
    control
      .setup('ada')
      .archives.map(({ kind, name }) => `${kind}/${name}`)
      .sort(),
    ['marketplace/shop', 'plugin/shop__tool']
  );
  assert.deepEqual(control.setup('ada').addedBuiltins, ['team/shop']);

  const next = open('two');
  const setup = control.setup('ada');
  await next.sync.apply(setup.archives, setup.addedBuiltins);
  assert.deepEqual(stateOf(next.folders.plugins), { marketplaces: [marketplace], installed: [installed], addedBuiltins: ['team/shop'] });
  assert.equal(readFileSync(join(next.folders.plugins, 'installed', 'shop__tool', 'tool.txt'), 'utf8'), 'the plugin');
  assert.equal(readFileSync(join(next.folders.plugins, 'marketplaces', 'shop', 'repo', 'file'), 'utf8'), 'of the repository');
  const sent = control.log.operations.length;
  await next.sync.sendChanges();
  assert.equal(control.log.operations.length, sent, 'nothing changed, so nothing is sent');

  writeFileSync(join(next.folders.plugins, 'state.json'), JSON.stringify({ marketplaces: [], installed: [], addedBuiltins: ['team/shop'] }));
  await next.sync.sendChanges();
  assert.deepEqual(control.setup('ada').archives, []);
});

test('a call that is given up ends the git, search and commands started for it', async (context) => {
  const folder = mkdtempSync(join(tmpdir(), 'given-up-'));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  const controller = new AbortController();
  const sandbox = new SandboxManager();
  const run = () => sandbox.execute({ command: 'sleep 30', cwd: folder, env: scrubbedEnv(), timeoutSec: 60 }, folder, { enabled: false, network: false }, {});
  const started = Date.now();
  const command = runWithCallSignal(controller.signal, run);
  // Waits for input that never comes.
  const hooked = runWithCallSignal(controller.signal, () => gitExec(folder, ['hash-object', '--stdin']));
  setTimeout(() => controller.abort(), 200);
  await assert.rejects(hooked);
  const { exitCode } = await command;
  assert.notEqual(exitCode, 0);
  assert.ok(Date.now() - started < 15_000);
  // Outside a call nothing is cut short.
  const version = await gitExec(folder, ['--version']);
  assert.equal(version.code, 0);
});

/** The approvals git is told to send to the control plane for a chat. */
const approvalsSent = (chatId: string) =>
  runInThread(chatId, () => {
    const environment = scrubbedEnv();

    return Array.from({ length: Number(environment.GIT_CONFIG_COUNT) }, (_, i) =>
      [environment[`GIT_CONFIG_VALUE_${i}`]].filter((value) => value.startsWith('x-pengy-git-approval'))
    ).flat();
  });

test('git carries the approvals of its chat and of the chats that started it, and no other’s', async (context) => {
  const { session, dir } = await setUp(context);
  const environment = openCommandEnvironment(session, {
    dataDir: dir,
    hosts: () => [HOST],
    approvalsOf: (chatId) => (chatId === 'worker' ? ['worker', 'chat'] : [chatId])
  });
  context.after(() => environment.close());
  const approval = (chatId: string, credentialId: string, token: string) => ({ chatId, credentialId, token });
  session.gitApprovals.keep([approval('chat', 'work', 'old'), approval('other', 'work', 'others')]);
  session.gitApprovals.keep([approval('chat', 'work', 'first'), approval('chat', 'home', 'second')]);

  assert.deepEqual(await approvalsSent('chat'), ['x-pengy-git-approval: first,second']);
  assert.deepEqual(await approvalsSent('worker'), ['x-pengy-git-approval: first,second']);
  assert.deepEqual(await approvalsSent('other'), ['x-pengy-git-approval: others']);
  session.gitApprovals.forget('chat');
  assert.deepEqual(await approvalsSent('chat'), []);
});
