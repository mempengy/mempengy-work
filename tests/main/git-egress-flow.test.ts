import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer as createHttpsServer, type Server } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { storageRegistry } from '@mempengy/core/storage';
import { openAppDatabase, type AppDb } from '@mempengy/core/domains';
import { runInChat } from '@mempengy/core/agent/file-stamps';
import { GitCredentials } from '@mempengy/core/git-credentials';
import { CertificateAuthority } from '@mempengy/core/git-egress/ca';
import { GitApprovals } from '@mempengy/core/git-egress/approvals';
import { GitEgress, type GitUse } from '@mempengy/core/git-egress/egress';
import { createEgressHandler } from '@mempengy/core/git-egress/handler';
import { BubblewrapProvider } from '@mempengy/core/sandbox';
import { createComputeRuntime, createLinkPair, RuntimeRegistry } from '@mempengy/core/workspace/remote';

const cipher = { available: () => true, encrypt: (plain: string) => `enc:${plain}`, decrypt: (text: string) => text.slice(4) };
const TOKEN = 'ghp_thistokenmustneverreachacomputer';
const hasGit = spawnSync('git', ['--version']).status === 0;
const isSandboxAvailable = new BubblewrapProvider().isAvailable();

/** A git host: smart HTTP over `git http-backend`, which wants the right credential and says 401 without it. */
function startGitHost(root: string, hostCert: { cert: string; key: string }, seen: string[]): Promise<{ server: Server; port: number }> {
  const server = createHttpsServer(hostCert, (incoming, response) => {
    const path = (incoming.url ?? '').split('?')[0];
    const expected = `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`;
    seen.push(`${incoming.method} ${path} ${incoming.headers.authorization === expected ? 'authorized' : (incoming.headers.authorization ?? 'anonymous')}`);
    const chunks: Buffer[] = [];
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
    incoming.on('end', () => {
      if (path.startsWith('/api/')) {
        response.writeHead(incoming.headers.authorization === `Bearer ${TOKEN}` ? 200 : 401, { 'content-type': 'text/plain' });
        response.end(incoming.headers.authorization === `Bearer ${TOKEN}` ? 'signed-in' : 'no');

        return;
      }

      if (incoming.headers.authorization !== expected) {
        response.writeHead(401, { 'www-authenticate': 'Basic realm="git"' });
        response.end();

        return;
      }

      const body = Buffer.concat(chunks);
      const url = new URL(incoming.url ?? '/', 'https://x');
      const cgi = spawn('git', ['http-backend'], {
        env: {
          PATH: process.env.PATH ?? '',
          GIT_PROJECT_ROOT: root,
          GIT_HTTP_EXPORT_ALL: '1',
          REQUEST_METHOD: incoming.method ?? 'GET',
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          CONTENT_TYPE: String(incoming.headers['content-type'] ?? ''),
          CONTENT_LENGTH: String(body.length),
          REMOTE_USER: 'x-access-token',
          REMOTE_ADDR: '127.0.0.1'
        }
      });
      const out: Buffer[] = [];
      cgi.stdout.on('data', (chunk: Buffer) => out.push(chunk));
      cgi.on('close', () => {
        const raw = Buffer.concat(out);
        const split = raw.indexOf('\r\n\r\n');
        const head = raw.subarray(0, split).toString().split('\r\n');
        const status = head.find((line) => line.toLowerCase().startsWith('status:'));
        response.writeHead(
          status ? Number(status.split(' ')[1]) : 200,
          Object.fromEntries(
            head
              .filter((line) => !line.toLowerCase().startsWith('status:'))
              .map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()])
          )
        );
        response.end(raw.subarray(split + 4));
      });
      cgi.stdin.end(body);
    });
  });

  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as { port: number }).port })));
}

describe('a command’s git traffic through the server, over the executor channel', { skip: hasGit ? false : 'git is not installed' }, () => {
  let db: AppDb;
  let host: Server;
  let compute: ReturnType<typeof createComputeRuntime>;
  let registry: RuntimeRegistry;
  const approvals = new GitApprovals();
  const seen: string[] = [];
  const uses: GitUse[] = [];
  let credentialId = '';
  let personalId = '';
  let workspace = '';

  before(async () => {
    db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
    const root = mkdtempSync(join(tmpdir(), 'git-host-'));
    const bare = join(root, 'acme', 'app.git');
    mkdirSync(bare, { recursive: true });
    spawnSync('git', ['init', '--bare', '-b', 'main', bare]);
    spawnSync('git', ['-C', bare, 'config', 'http.receivepack', 'true']);
    const seedFolder = mkdtempSync(join(tmpdir(), 'git-seed-'));
    spawnSync('git', ['-C', seedFolder, 'init', '-b', 'main']);
    writeFileSync(join(seedFolder, 'README.md'), 'hello from the host\n');
    spawnSync('git', ['-C', seedFolder, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'add', '.']);
    spawnSync('git', ['-C', seedFolder, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-m', 'first']);
    spawnSync('git', ['-C', seedFolder, 'push', bare, 'main']);

    const hostAuthority = await CertificateAuthority.open(mkdtempSync(join(tmpdir(), 'git-host-ca-')));
    const started = await startGitHost(root, await hostAuthority.leafFor('127.0.0.1'), seen);
    host = started.server;

    const credentials = new GitCredentials(db, cipher);
    const authority = await CertificateAuthority.open(mkdtempSync(join(tmpdir(), 'git-egress-ca-')));
    const work = await credentials.add('alice', { label: 'Work', kind: 'github', host: 'github.com', pathPrefix: 'acme', secret: TOKEN });
    const personal = await credentials.add('alice', { label: 'Personal', kind: 'github', host: 'github.com', secret: TOKEN });
    credentialId = work.id;
    personalId = personal.id;
    const egress = new GitEgress({
      credentials,
      authority,
      approvals,
      ownsChat: (chatId, ownerId) => chatId.startsWith(`${ownerId}-`),
      isRunning: () => true,
      record: (use) => uses.push(use),
      upstream: { host: '127.0.0.1', port: started.port, ca: hostAuthority.certificatePem }
    });
    registry = new RegistryWithEgress(createEgressHandler({ egress, credentials, authority })).registry;
    const { runtimeId, credential } = await registry.issue('alice', 'laptop');
    const record = (await registry.authenticate(credential))!;
    compute = createComputeRuntime({ dataDir: mkdtempSync(join(tmpdir(), 'git-compute-')), runtimeId });
    const link = createLinkPair();
    registry.accept(record, link[0]);
    compute.runtime.attach(link[1]);
    workspace = mkdtempSync(join(tmpdir(), 'git-work-'));
    for (let i = 0; i < 100 && !registry.runtimeFor('alice')?.isConnected; i++) {
      await sleep(20);
    }

    // The computer is told it has credentials to route once the config arrives.
    await sleep(200);
  });

  after(async () => {
    compute.runtime.stop();
    compute.jobs.killAll();
    registry.revokeAll();
    host.close();
    await db.destroy();
  });

  const run = (command: string, settings = { enabled: false, network: false }) =>
    runInChat('alice-chat', () =>
      registry
        .runtimeFor('alice')!
        .workspace.exec.execute({ command, cwd: workspace, env: { PATH: process.env.PATH ?? '', HOME: workspace } }, workspace, settings)
    );

  it('is refused until the person says yes for this chat, and nothing reaches the host before', async () => {
    const before = seen.length;
    const refused = await run('git ls-remote https://github.com/acme/app.git 2>&1');

    assert.notEqual(refused.exitCode, 0);
    assert.equal(seen.length, before, 'the host heard nothing');
    assert.ok(uses.some((use) => use.outcome === 'needs-approval'));
  });

  it('clones and pushes once approved, with the host seeing the credential and the command never holding it', async () => {
    approvals.allow('alice-chat', credentialId);
    approvals.allow('alice-chat', personalId);
    const cloned = await run('git clone https://github.com/acme/app.git app 2>&1 && cat app/README.md');
    assert.equal(cloned.exitCode, 0, cloned.output);
    assert.match(cloned.output, /hello from the host/);
    assert.ok(
      seen.some((line) => line.includes('authorized')),
      'the host saw the credential'
    );

    const pushed = await run(
      'cd app && echo more >> README.md && git -c user.name=t -c user.email=t@example.com commit -qam change && git push origin main 2>&1 && git ls-remote origin main'
    );
    assert.equal(pushed.exitCode, 0, pushed.output);

    const environment = await run('env; cat ~/.gitconfig app/.git/config 2>/dev/null; true');
    assert.equal(environment.output.includes(TOKEN), false, 'the token is nowhere a command can read');
    assert.match(environment.output, /GH_TOKEN=proxy-injected/);
    assert.equal(JSON.stringify(uses).includes(TOKEN), false);
  });

  it('serves a tool that reads the CA bundle from the environment, with the API’s bearer form', async () => {
    const api = await run('curl -fsS https://github.com/api/v3/user 2>&1');

    assert.equal(api.exitCode, 0, api.output);
    assert.match(api.output, /signed-in/);
  });

  it(
    'works in the sandbox with the network off, where the proxy is the only way out',
    { skip: isSandboxAvailable ? false : 'bubblewrap cannot start here' },
    async () => {
      const sandboxed = await run(
        'git ls-remote https://github.com/acme/app.git 2>&1 && git clone -q https://github.com/acme/app.git second 2>&1 && cat second/README.md',
        { enabled: true, network: false }
      );
      assert.equal(sandboxed.exitCode, 0, sandboxed.output);
      assert.equal(sandboxed.sandboxed, true);

      const direct = await run('curl -sS --noproxy "*" -m 3 https://example.com 2>&1; true', { enabled: true, network: false });
      assert.doesNotMatch(direct.output, /Example Domain/, 'the network is still off for everything else');
    }
  );

  it('stops serving a chat that is not approved for a credential it was never given', async () => {
    const other = await runInChat('alice-other', () =>
      registry
        .runtimeFor('alice')!
        .workspace.exec.execute(
          { command: 'git ls-remote https://github.com/acme/app.git 2>&1', cwd: workspace, env: { PATH: process.env.PATH ?? '', HOME: workspace } },
          workspace,
          { enabled: false, network: false }
        )
    );

    assert.notEqual(other.exitCode, 0, 'another chat has not been approved');
  });
});

/** A registry that knows the egress, as the server makes it. */
class RegistryWithEgress {
  readonly registry: RuntimeRegistry;

  constructor(egress: ReturnType<typeof createEgressHandler>) {
    this.registry = new RuntimeRegistry({ egress });
  }
}
