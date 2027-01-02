// The git address: requests go through the control plane with the user's credential, redirects and large files come back through the
// control plane, and no credential is in anything a container reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';
import { NetworkApprovals } from '@mempengy/core/agent/network-approvals';
import { openGitAccess } from '@mempengy/core/container/runtime/git-access';
import { CHAT_HEADER, CONTAINER_PATHS, type ContainerSetup } from '@mempengy/core/container/protocol';
import { DEFAULT_EGRESS_POLICY, type EgressPolicy } from '@mempengy/core/git-egress/egress';
import { runAsOwner } from '@mempengy/core/ownership';
import { fieldOf } from '../support/field';
import { joinContainer, listen, startControlPlane, type TestControlPlane } from '../support/control-plane';

const TOKEN = 'ghp_0123456789abcdefghijklmnop';
const OID = 'a'.repeat(64);
const BASIC = `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`;

async function newChat(plane: TestControlPlane, ownerId: string) {
  return runAsOwner(ownerId, () =>
    plane.stores.threads.create({
      title: 'Chat',
      titleSource: 'user',
      workspace: null,
      model: 'm',
      projectId: null,
      parentId: null,
      workspaceId: null,
      mode: 'work',
      permission: null,
      sandbox: null
    })
  );
}

/** A git host that wants the token, and keeps large files on its own address as GitLab does. */
async function startHost() {
  const requests: { method: string; url: string; authorization?: string; body: string }[] = [];
  const state = { status: 200 };
  const answer = (incoming: IncomingMessage, response: ServerResponse) => {
    const origin = `http://${incoming.headers.host}`;
    if (incoming.url!.startsWith('/old.git/')) {
      return response.writeHead(301, { location: `${origin}${incoming.url!.replace('/old.git/', '/repo.git/')}` }).end();
    }

    if (incoming.url!.endsWith('/info/lfs/objects/batch')) {
      const header = { Authorization: incoming.headers.authorization, 'x-kept': 'yes' };

      return response.writeHead(200, { 'content-type': 'application/vnd.git-lfs+json' }).end(
        JSON.stringify({
          objects: [
            { oid: OID, actions: { upload: { href: `${origin}/repo.git/gitlab-lfs/objects/${OID}/5`, header } } },
            { oid: OID, actions: { download: { href: 'https://storage.example/signed?sig=1', header: { authorization: 'Signed abc' } } } }
          ]
        })
      );
    }

    return response.writeHead(state.status, { 'content-type': 'text/plain', 'set-cookie': 'a=1' }).end(`hello ${incoming.headers.authorization ?? 'stranger'}`);
  };

  const server = await listen((incoming, response) => {
    let body = '';
    incoming.on('data', (chunk) => (body += chunk));
    incoming.on('end', () => {
      requests.push({ method: incoming.method!, url: incoming.url!, authorization: incoming.headers.authorization, body });
      answer(incoming, response);
    });
  });

  return { ...server, requests, state };
}

async function setUp(database: string, policy: Partial<EgressPolicy> = {}) {
  const host = await startHost();
  const plane = await startControlPlane(database, {
    gitUpstreamOf: () => new URL(host.url),
    gitPolicy: { ...DEFAULT_EGRESS_POLICY, ...policy }
  });
  const server = await plane.git.addServer('alice', { providerId: 'github', baseUrl: 'https://git.example', label: 'Git Example' });
  const credential = await plane.git.accounts.add('alice', { serverId: server.id, label: 'Work', method: 'token', secret: TOKEN });
  const chat = await newChat(plane, 'alice');
  const alice = await joinContainer(plane, 'alice');
  const carried = () => ({ [CHAT_HEADER]: chat.id });
  const git = (path: string, init: RequestInit = {}) =>
    alice.request(`${CONTAINER_PATHS.git}/git.example${path}`, { redirect: 'manual', ...init, headers: { ...carried(), ...init.headers } });
  const fetchRefs = () => git('/repo.git/info/refs?service=git-upload-pack');

  return { host, plane, alice, credential, chat, git, fetchRefs, carried };
}

test('git requests carry the user’s credential and mask it from answers and headers', async () => {
  const { host, fetchRefs } = await setUp('git');
  const answer = await fetchRefs();
  assert.equal(answer.status, 200);
  assert.equal(host.requests[0].authorization, BASIC);
  const text = `${await answer.text()}${JSON.stringify([...answer.headers])}`;
  assert.doesNotMatch(text, /eC1hY2Nlc3MtdG9rZW46|ghp_|a=1/);
});

test('a redirect on the host and a large file on the host come back through the control plane, without the credential', async () => {
  const { host, plane, git } = await setUp('git');
  const base = `${plane.url}${CONTAINER_PATHS.git}/git.example`;
  const moved = await git('/old.git/info/refs?service=git-upload-pack');
  assert.equal(moved.headers.get('location'), `${base}/repo.git/info/refs?service=git-upload-pack`);

  const batch = await git('/repo.git/info/lfs/objects/batch', { method: 'POST', body: '{"operation":"upload"}' });
  const text = await batch.text();
  assert.doesNotMatch(text, /eC1hY2Nlc3MtdG9rZW46|\*\*\*/);
  const [own, elsewhere] = (JSON.parse(text) as { objects: { actions: Record<string, { href: string; header: object }> }[] }).objects;
  assert.deepEqual(own.actions.upload, { href: `${base}/repo.git/gitlab-lfs/objects/${OID}/5`, header: { 'x-kept': 'yes' } });
  assert.deepEqual(elsewhere.actions.download, { href: 'https://storage.example/signed?sig=1', header: { authorization: 'Signed abc' } });

  const path = own.actions.upload.href.slice(base.length);
  const upload = await git(path, { method: 'PUT', body: 'large' });
  assert.equal(upload.status, 200);
  assert.deepEqual([host.requests.at(-1)!.body, host.requests.at(-1)!.authorization], ['large', BASIC]);
});

test('a compressed push is refused when pushes are checked, as the old proxy does, and the audit says what happened', async () => {
  const { plane, chat, git } = await setUp('git', { pushBranchPrefix: 'pengy/' });
  const answer = await git('/repo.git/git-receive-pack', { method: 'POST', body: gzipSync('0000'), headers: { 'content-encoding': 'gzip' } });
  assert.equal(answer.status, 403);
  assert.match(await answer.text(), /compressed/);
  // The audit is written behind the answer.
  const read = () => runAsOwner('alice', () => plane.appDb.selectFrom('git_account_uses').selectAll().execute());
  let uses = await read();
  for (let tries = 0; !uses.length && tries < 200; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    uses = await read();
  }

  assert.deepEqual(
    uses.map((use) => [use.outcome, use.chat_id === chat.id]),
    [['rejected', true]]
  );
});

/** A request with its path exactly as written: `fetch` would tidy it. */
function raw(url: string, path: string, headers: Record<string, string>) {
  return new Promise<number>((resolve, reject) => {
    const request = httpRequest(url, { path, headers, agent: false }, (response) => {
      response.resume();
      resolve(response.statusCode!);
    });
    request.on('error', reject);
    request.end();
  });
}

test('no address leads the credential to another host, port or path', async () => {
  const { host, plane, alice, carried } = await setUp('git');
  const headers = { ...alice.headers, ...carried() };
  const ask = (address: string) => raw(plane.url, `${CONTAINER_PATHS.git}/${address}`, headers);
  const refs = 'info/refs?service=git-upload-pack';
  for (const address of [
    `user@git.example/repo.git/${refs}`,
    `git.example%2f@evil.example/repo.git/${refs}`,
    `git.example\\@evil.example/repo.git/${refs}`,
    `git.example/repo.git%2f..%2f..%2fapi/${refs}`,
    `git.example/a/../repo.git/${refs}`,
    'git.example/repo.git/api/v4/user',
    'git.example/api/v4/projects/1/repository/archive',
    `git.example//evil.example/repo.git/${refs}`,
    `git.example/repo.git/info/lfs/objects/${OID}/../../../../api`,
    'git.example/repo.git/info/refs?service=other'
  ]) {
    assert.equal(await ask(address), 403, address);
  }

  assert.equal(host.requests.length, 0);
  // Another writing of the host has no credential of its own: the request goes without one.
  for (const spelled of ['git.example.', 'git.example:8443', 'evil.example', 'git.example.evil.example']) {
    assert.equal(await ask(`${spelled}/repo.git/${refs}`), 200, spelled);
  }

  assert.equal(host.requests.length, 4);
  assert.ok(host.requests.every((request) => request.authorization === undefined));
  // Letter case is no other host.
  assert.equal(await ask(`GIT.Example/repo.git/${refs}`), 200);
  assert.equal(host.requests.at(-1)!.authorization, BASIC);
});

test('one user’s credential is never used for another', async () => {
  const { host, plane, carried } = await setUp('git');
  const bob = await joinContainer(plane, 'bob');
  const answer = await bob.request(`${CONTAINER_PATHS.git}/git.example/repo.git/info/refs?service=git-upload-pack`, { headers: carried() });
  assert.equal(answer.status, 200);
  assert.equal(host.requests[0].authorization, undefined);
});

test('a host’s refusal of the credential does not say the credential back', async () => {
  const { host, plane, fetchRefs } = await setUp('git');
  host.state.status = 401;
  const answer = await fetchRefs();
  assert.equal(answer.status, 401);
  assert.doesNotMatch(await answer.text(), /eC1hY2Nlc3MtdG9rZW46/);
  const [saved] = await plane.git.list('alice');
  assert.equal(saved.needsSignIn, true);
});

test('a container is told which accounts it may ask for, without their secrets, and tracks approval in the loop', async () => {
  const { alice, credential } = await setUp('git');
  const setup = await alice.value<ContainerSetup>('setup.read', []);
  assert.deepEqual(setup.gitAccounts, [
    {
      id: credential.id,
      serverId: credential.serverId,
      providerId: 'github',
      method: 'token',
      label: 'Work',
      host: 'git.example',
      pathPrefix: '',
      isAsked: true
    }
  ]);
  const approvals = new NetworkApprovals();
  const access = openGitAccess(() => setup, approvals).access();
  assert.ok(approvals.needsGitApproval('chat', { host: 'Git.Example', path: 'repo.git' }));
  assert.ok(!approvals.needsGitApproval('chat', { host: 'other.example' }));
  assert.equal(await fieldOf(access.find('chat', 'git.example', '/repo.git'), 'id'), credential.id);
  access.allow('chat', credential.id);
  assert.ok(!approvals.needsGitApproval('chat', { host: 'Git.Example', path: 'repo.git' }));
  approvals.forget('chat');
  assert.ok(approvals.needsGitApproval('chat', { host: 'Git.Example', path: 'repo.git' }));
});
