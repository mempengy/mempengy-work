import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer as createHttpsServer, request as httpsRequest, type Server } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { duplexPair } from 'node:stream';
import { connect } from 'node:tls';
import { storageRegistry } from '@mempengy/core/storage';
import { openAppDatabase, type AppDb } from '@mempengy/core/domains';
import { GitHosting } from '@mempengy/core/git-hosting/hosting';
import { CertificateAuthority } from '@mempengy/core/git-egress/ca';
import { GitApprovals } from '@mempengy/core/git-egress/approvals';
import { GitEgress, type GitUse, type EgressPolicy, type TunnelRequest } from '@mempengy/core/git-egress/egress';
import { mainFeatures } from '@mempengy/features/main';

const cipher = { available: () => true, encrypt: (plain: string) => `enc:${plain}`, decrypt: (text: string) => text.slice(4) };
const providers = mainFeatures.flatMap((feature) => feature.gitProviders ?? []);

describe('the git egress', () => {
  let db: AppDb;
  let authority: CertificateAuthority;
  let upstream: Server;
  let upstreamPort = 0;
  const seen: { path: string; authorization?: string; custom?: string }[] = [];
  let upstreamStatus = 200;
  let upstreamTrust = '';
  const uses: GitUse[] = [];
  const hosting = (policy?: EgressPolicy) =>
    new GitHosting({
      db,
      cipher,
      providers,
      policy,
      redirect: { kind: 'loopback' },
      appName: 'Pengy Test',
      canKeepClientSecrets: false
    });

  before(async () => {
    db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
    authority = await CertificateAuthority.open(mkdtempSync(join(tmpdir(), 'egress-ca-')));
    const hostCa = await CertificateAuthority.open(mkdtempSync(join(tmpdir(), 'egress-upstream-')));
    const leaf = await hostCa.leafFor('127.0.0.1');
    upstream = createHttpsServer({ cert: leaf.cert, key: leaf.key }, (incoming, response) => {
      seen.push({ path: incoming.url ?? '', authorization: incoming.headers.authorization, custom: String(incoming.headers['x-custom'] ?? '') });
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.on('end', () => {
        response.writeHead(upstreamStatus, { 'content-type': 'text/plain' });
        response.end(`echo:${Buffer.concat(chunks).toString()}`);
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamPort = (upstream.address() as { port: number }).port;
    // The real host's certificate is the test authority's: the egress is told to trust it.
    upstreamTrust = hostCa.certificatePem;
  });
  after(async () => {
    upstream.close();
    await db.destroy();
  });

  const egressWith = (approvals: GitApprovals, policy?: EgressPolicy, extra: { isRunning?: boolean; requestsPerMinute?: number } = {}) =>
    new GitEgress({
      accounts: hosting(policy),
      authority,
      approvals,
      policy,
      ownsChat: (chatId, ownerId) => chatId.startsWith(`${ownerId}-`),
      isRunning: () => extra.isRunning ?? true,
      record: (use) => uses.push(use),
      upstream: { host: '127.0.0.1', port: upstreamPort, ca: upstreamTrust },
      requestsPerMinute: extra.requestsPerMinute
    });

  const tunnelFor = (ownerId: string, host = 'github.com'): TunnelRequest => ({ ownerId, chatId: `${ownerId}-chat`, host, port: 443 });

  /** What the computer does: opens the tunnel, trusts only the server's authority, and sends one request. */
  async function send(
    egress: GitEgress,
    tunnel: TunnelRequest,
    path: string,
    { headers = {}, body }: { headers?: Record<string, string>; body?: string } = {}
  ) {
    const [computerEnd, serverEnd] = duplexPair();
    await egress.serve(tunnel, serverEnd);

    return new Promise<{ status: number; text: string }>((resolve, reject) => {
      const outgoing = httpsRequest(
        {
          method: body === undefined ? 'GET' : 'POST',
          path,
          host: tunnel.host,
          headers,
          createConnection: () => connect({ socket: computerEnd, servername: tunnel.host, ca: authority.certificatePem })
        },
        (answer) => {
          const chunks: Buffer[] = [];
          answer.on('data', (chunk: Buffer) => chunks.push(chunk));
          answer.on('end', () => resolve({ status: answer.statusCode ?? 0, text: Buffer.concat(chunks).toString() }));
        }
      );
      outgoing.on('error', reject);
      outgoing.end(body);
    });
  }

  it('adds the account to a request the chat may make, drops the computer header, and intercepts apiOrigins hosts', async () => {
    const stored = await hosting().accounts.add('alice', { serverId: 'github', label: 'Work', method: 'token', secret: 'ghp_realsecret' });
    const approvals = new GitApprovals();
    const egress = egressWith(approvals);

    const denied = await send(egress, tunnelFor('alice'), '/acme/app.git/info/refs?service=git-upload-pack', {
      headers: { authorization: 'Bearer proxy-injected' }
    });
    assert.equal(denied.status, 403);
    assert.match(denied.text, /credential_access tool/);
    assert.equal(seen.length, 0, 'nothing went upstream before the user said yes');

    approvals.allow('alice-chat', stored.id);
    const allowed = await send(egress, tunnelFor('alice'), '/acme/app.git/info/refs?service=git-upload-pack', {
      headers: { authorization: 'Bearer proxy-injected', 'x-custom': 'kept' }
    });
    assert.equal(allowed.status, 200);
    assert.equal(seen.at(-1)?.authorization, `Basic ${Buffer.from('x-access-token:ghp_realsecret').toString('base64')}`);
    assert.equal(seen.at(-1)?.custom, 'kept');
    assert.equal(seen.at(-1)?.path, '/acme/app.git/info/refs?service=git-upload-pack');

    // API origin host (`api.github.com`) is also intercepted and sent with Bearer auth.
    assert.equal(await egress.refusal(tunnelFor('alice', 'api.github.com')), null);
    const api = await send(egress, tunnelFor('alice', 'api.github.com'), '/user');
    assert.equal(api.status, 200);
    assert.equal(seen.at(-1)?.authorization, 'Bearer ghp_realsecret');
    assert.equal(JSON.stringify(uses).includes('ghp_realsecret'), false, 'the audit record never holds the secret');
    assert.ok(uses.some((use) => use.outcome === 'needs-approval') && uses.some((use) => use.outcome === 'sent'));
    assert.equal(
      uses.every((use) => !use.path.includes('?')),
      true,
      'nor a query string'
    );
  });

  it('sends bodies through, sends no account outside its paths, and asks no one when auto-approved', async () => {
    const server = await hosting().addServer('bob', { providerId: 'plain-git', baseUrl: 'https://git.example.com', label: 'Example' });
    const account = await hosting().accounts.add('bob', {
      serverId: server.id,
      label: 'Acme',
      method: 'password',
      username: 'bob',
      secret: 'pw',
      pathPrefix: 'acme',
      isAutoApproved: true
    });
    assert.equal(account.isAutoApproved, true);
    const egress = egressWith(new GitApprovals());

    const pushed = await send(egress, tunnelFor('bob', 'git.example.com'), '/acme/app.git/git-receive-pack', { body: 'PACKDATA' });
    assert.equal(pushed.text, 'echo:PACKDATA');
    assert.equal(seen.at(-1)?.authorization, `Basic ${Buffer.from('bob:pw').toString('base64')}`);

    await send(egress, tunnelFor('bob', 'git.example.com'), '/other/app.git/info/refs');
    assert.equal(seen.at(-1)?.authorization, undefined, 'a path the account is not for goes out without it');
    assert.equal(uses.at(-1)?.outcome, 'anonymous');
  });

  it('allows read-only service tunnels without chat approval and blocks writes', async () => {
    await hosting().accounts.add('svc', { serverId: 'github', label: 'Work', method: 'token', secret: 'ghp_svc' });
    const egress = egressWith(new GitApprovals());
    const serviceTunnel: TunnelRequest = { ownerId: 'svc', chatId: null, host: 'github.com', port: 443 };

    assert.equal(await egress.refusal(serviceTunnel), null);
    const fetched = await send(egress, serviceTunnel, '/acme/app.git/info/refs?service=git-upload-pack');
    assert.equal(fetched.status, 200);
    const pushed = await send(egress, serviceTunnel, '/acme/app.git/git-receive-pack', { body: 'PACKDATA' });
    assert.equal(pushed.status, 403);
  });

  it('marks an account the host rejects, and stops using it', async () => {
    await hosting().accounts.add('carol', { serverId: 'gitlab', label: 'Old', method: 'token', secret: 'expired', isAutoApproved: true });
    const egress = egressWith(new GitApprovals(), undefined);
    upstreamStatus = 401;
    const answer = await send(egress, tunnelFor('carol', 'gitlab.com'), '/x/y.git/info/refs');
    upstreamStatus = 200;

    assert.equal(answer.status, 401);
    const [stored] = await hosting().list('carol');
    assert.equal(stored.needsSignIn, true);
    assert.equal(await egress.refusal(tunnelFor('carol', 'gitlab.com')), 'You have no account for that host.');
  });

  it('refuses a tunnel the server should not serve, and says why', async () => {
    await hosting().accounts.add('dave', { serverId: 'github', label: 'x', method: 'token', secret: 's' });
    const approvals = new GitApprovals();

    assert.equal(await egressWith(approvals).refusal(tunnelFor('dave')), null);
    assert.equal(await egressWith(approvals).refusal({ ...tunnelFor('dave'), chatId: 'erin-chat' }), 'That chat is not yours.');
    assert.equal(await egressWith(approvals, undefined, { isRunning: false }).refusal(tunnelFor('dave')), 'No run of that chat is going.');
    assert.equal(await egressWith(approvals).refusal(tunnelFor('dave', 'gitlab.com')), 'You have no account for that host.');
    assert.match(
      (await egressWith(approvals, { allowUserCredentials: false, allowedHosts: [], requireApproval: true }).refusal(tunnelFor('dave'))) ?? '',
      /does not let chats/
    );
    assert.match(
      (await egressWith(approvals, { allowUserCredentials: true, allowedHosts: ['gitlab.com'], requireApproval: true }).refusal(tunnelFor('dave'))) ?? '',
      /does not let credentials/
    );
  });

  it('slows a chat that sends too many requests with an account', async () => {
    await hosting().accounts.add('frank', { serverId: 'github', label: 'x', method: 'token', secret: 's', isAutoApproved: true });
    const egress = egressWith(new GitApprovals(), undefined, { requestsPerMinute: 2 });
    const statuses = [];
    for (let i = 0; i < 4; i++) {
      const reply = await send(egress, tunnelFor('frank'), '/a/b');
      statuses.push(reply.status);
    }

    assert.deepEqual(statuses, [200, 200, 429, 429]);
  });

  describe('with a prefix every push must keep to', () => {
    const line = (text: string) => `${(text.length + 4).toString(16).padStart(4, '0')}${text}`;
    const command = (ref: string, newId = 'a'.repeat(40)) => line(`${'0'.repeat(40)} ${newId} ${ref}\0 report-status agent=git/2.43\n`);
    const push = (...refs: string[]) =>
      `${refs.map((ref, i) => (i === 0 ? command(ref) : line(`${'0'.repeat(40)} ${'b'.repeat(40)} ${ref}\n`))).join('')}0000PACKDATA`;
    const policy: EgressPolicy = { allowUserCredentials: true, allowedHosts: [], requireApproval: false, pushBranchPrefix: 'pengy/' };

    const pushAs = async (owner: string, body: string, headers: Record<string, string> = {}) => {
      await hosting(policy).accounts.add(owner, { serverId: 'github', label: 'x', method: 'token', secret: 'ghp_push', isAutoApproved: true });
      const before = seen.length;
      const reply = await send(egressWith(new GitApprovals(), policy), tunnelFor(owner), '/acme/app.git/git-receive-pack', { body, headers });

      return { reply, wentUpstream: seen.length > before };
    };

    it('lets a push to a branch under the prefix through, whole, with the account', async () => {
      const body = push('refs/heads/pengy/3f2a9c1e');
      const { reply, wentUpstream } = await pushAs('pushy1', body);

      assert.equal(reply.status, 200);
      assert.equal(reply.text, `echo:${body}`, 'the commands and the pack reach the host as sent');
      assert.equal(wentUpstream, true);
      assert.match(seen.at(-1)?.authorization ?? '', /^Basic /);
    });

    it('stops a push to any other branch, a tag, or a deletion of one, before the account is used', async () => {
      for (const [owner, refs] of [
        ['pushy2', ['refs/heads/main']],
        ['pushy3', ['refs/tags/v1']],
        ['pushy4', ['refs/heads/pengy/ok', 'refs/heads/release']],
        ['pushy5', ['refs/heads/pengy/../main']],
        ['pushy6', ['refs/heads/pengyx/other']]
      ] as const) {
        const { reply, wentUpstream } = await pushAs(owner, push(...refs));

        assert.equal(reply.status, 403, refs.join());
        assert.match(reply.text, /may only change branches named pengy\//);
        assert.equal(wentUpstream, false);
      }

      assert.equal(
        uses.some((use) => use.outcome === 'rejected' && use.status === 403),
        true,
        'it is in the record'
      );
    });

    it('stops a push it cannot read, and one that names nothing', async () => {
      const unreadable = await pushAs('pushy7', 'not a push at all');
      const empty = await pushAs('pushy8', '0000PACKDATA');
      assert.equal(unreadable.reply.status, 403);
      assert.equal(empty.reply.status, 403);
      const compressed = await pushAs('pushy9', push('refs/heads/pengy/x'), { 'content-encoding': 'gzip' });

      assert.equal(compressed.reply.status, 403);
      assert.match(compressed.reply.text, /compressed/);
    });

    it('does not touch reads: a fetch and the ref discovery go through', async () => {
      await hosting(policy).accounts.add('pushy10', { serverId: 'github', label: 'x', method: 'token', secret: 's', isAutoApproved: true });
      const egress = egressWith(new GitApprovals(), policy);

      const discovery = await send(egress, tunnelFor('pushy10'), '/acme/app.git/info/refs?service=git-receive-pack');
      const fetched = await send(egress, tunnelFor('pushy10'), '/acme/app.git/git-upload-pack', { body: '0000' });
      assert.equal(discovery.status, 200);
      assert.equal(fetched.status, 200);
    });
  });
});
