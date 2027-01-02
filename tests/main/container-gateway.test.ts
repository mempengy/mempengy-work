// The gateway and the git address against stand-in services: a secret goes only to its own origin, never back to the container, and
// git is passed on under the same rules as the proxy of the old design.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gatewayUrl, CONTAINER_PATHS } from '@mempengy/core/container/protocol';
import { isInternalAddress } from '@mempengy/core/container/control/network';
import { mutateUserSettings, openSettingsFromRows } from '@mempengy/core/container/control/user-settings';
import { createUsageMeter } from '@mempengy/core/container/control/usage-meter';
import { DEFAULT_EGRESS_POLICY } from '@mempengy/core/git-egress/egress';
import { runAsOwner } from '@mempengy/core/ownership';
import { mainFeatures } from '@mempengy/features/main';
import { joinContainer, listen, startControlPlane, testCipher } from '../support/control-plane';

const statusOf = <Value>(value: Promise<{ status: Value }>) => value.then(({ status }) => status);

const run = promisify(execFile);

test('internal addresses are recognised however they are written', () => {
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '169.254.169.254',
    '192.168.1.1',
    '::1',
    'fe80::1',
    'fd00::1',
    '::ffff:10.0.0.1',
    '64:ff9b::a00:1',
    '0.0.0.0'
  ]) {
    assert.ok(isInternalAddress(address), address);
  }

  assert.ok(!isInternalAddress('93.184.216.34'));
  assert.ok(!isInternalAddress('2606:4700::1111'));
});

test('usage is read from whole and streamed answers', () => {
  const read = (...chunks: string[]) => {
    const meter = createUsageMeter();
    chunks.forEach((chunk) => meter.take(new TextEncoder().encode(chunk)));

    return meter.finish();
  };

  assert.deepEqual(read('{"usage":{"prompt_tokens":5,', '"completion_tokens":7}}'), { input: 5, output: 7, cacheRead: 0, cacheWrite: 0, reported: true });
  const anthropic = read(
    'data: {"type":"message_start","message":{"usage":{"input_tokens":3,"cache_read_input_tokens":2}}}\n\ndata: {"type":"message_delta","usage":{"output_',
    'tokens":9}}\n\n'
  );
  assert.deepEqual(anthropic, { input: 5, output: 9, cacheRead: 2, cacheWrite: 0, reported: true });
});

test('the gateway adds a secret only for its own origin, drops the container’s, and counts what was used', async () => {
  const seen: Record<string, unknown>[] = [];
  const provider = await listen((incoming, response) => {
    seen.push({ path: incoming.url, ...incoming.headers });
    if (incoming.url === '/v1/moved') {
      response.writeHead(302, { location: 'https://elsewhere.example/', 'set-cookie': 'a=1' }).end();
    } else {
      response.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'a=1' });
      response.end('{"usage":{"prompt_tokens":11,"completion_tokens":4}}');
    }
  });
  const plane = await startControlPlane('gateway');
  await mutateUserSettings(
    { documents: plane.documents, ownerId: 'alice', cipher: testCipher },
    (settings) => void settings.addCustomProvider('mine', `${provider.url}/v1`, 'sk-mine')
  );
  const [custom] = openSettingsFromRows(await plane.documents.rows('alice'), testCipher).customProviders;
  const alice = await joinContainer(plane, 'alice');
  const bob = await joinContainer(plane, 'bob');
  const through = (target: string) => new URL(gatewayUrl(plane.url, 'provider', custom.id, target)).pathname;

  const answer = await alice.request(through(`${provider.url}/v1/chat`), {
    method: 'POST',
    headers: { cookie: 'x=1', 'x-api-key': 'guess', 'x-pengy-chat': 'not-mine' },
    body: '{"model":"m1"}'
  });
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get('set-cookie'), null);
  assert.equal(seen[0].authorization, 'Bearer sk-mine');
  assert.equal(seen[0].cookie, undefined);
  assert.equal(seen[0]['x-api-key'], undefined);
  assert.equal(seen[0]['x-pengy-chat'], undefined);
  await answer.text();

  const moved = await alice.request(through(`${provider.url}/v1/moved`), { redirect: 'manual' });
  assert.equal(moved.status, 302);
  assert.equal(seen.length, 2, 'a redirect is not followed');

  assert.equal(await statusOf(alice.request(through('http://127.0.0.1:1/v1'))), 403, 'another origin');
  assert.equal(await statusOf(bob.request(through(`${provider.url}/v1/chat`))), 403, 'another user');
  assert.equal(seen.length, 2);

  for (let tries = 0; ; tries++) {
    const rows = await runAsOwner('alice', () => plane.appDb.selectFrom('token_usage').selectAll().execute());
    if (rows.length) {
      assert.equal(Number(rows[0].input), 11);
      assert.equal(rows[0].thread_id, null, 'a chat that is not the user’s is not filed under');
      break;
    }

    assert.ok(tries < 200);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
});

test('an internal address is refused unless the operator allows it', async () => {
  const plane = await startControlPlane('gateway', { addresses: { allowedInternalHosts: [], resolve: async () => ['127.0.0.1'] } });
  await mutateUserSettings(
    { documents: plane.documents, ownerId: 'alice', cipher: testCipher },
    (settings) => void settings.addCustomProvider('mine', 'http://innocent.example/v1', 'k')
  );
  const [custom] = openSettingsFromRows(await plane.documents.rows('alice'), testCipher).customProviders;
  const alice = await joinContainer(plane, 'alice');
  const response = await alice.request(new URL(gatewayUrl(plane.url, 'provider', custom.id, 'http://innocent.example/v1')).pathname);
  assert.equal(response.status, 403);
  assert.match(await response.text(), /internal address/);
});

test('git pushes and fetches through the control plane, and a refused push says why', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-git-address-'));
  const git = (cwd: string, ...args: string[]) =>
    run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], {
      cwd,
      env: { PATH: process.env.PATH, HOME: dir, GIT_TERMINAL_PROMPT: '0' }
    });
  try {
    await git(dir, 'init', '--bare', 'repo.git');
    await git(join(dir, 'repo.git'), 'config', 'http.receivepack', 'true');
    // Git's own server program, behind a few lines of HTTP.
    const host = await listen((incoming, response) => {
      const url = new URL(incoming.url!, 'http://git');
      const backend = execFile(
        'git',
        ['http-backend'],
        {
          encoding: 'buffer',
          env: {
            PATH: process.env.PATH,
            GIT_PROJECT_ROOT: dir,
            GIT_HTTP_EXPORT_ALL: '1',
            PATH_INFO: url.pathname,
            QUERY_STRING: url.search.slice(1),
            REQUEST_METHOD: incoming.method,
            CONTENT_TYPE: incoming.headers['content-type'] ?? '',
            HTTP_CONTENT_ENCODING: incoming.headers['content-encoding'] ?? '',
            HTTP_GIT_PROTOCOL: String(incoming.headers['git-protocol'] ?? ''),
            REMOTE_USER: 'someone'
          }
        },
        (_error, stdout) => {
          const end = stdout.indexOf('\r\n\r\n');
          const headers = stdout.subarray(0, end).toString().split('\r\n');
          const status = Number(/^Status: (\d+)/.exec(headers[0])?.[1] ?? 200);
          response.writeHead(status, Object.fromEntries(headers.filter((line) => !line.startsWith('Status')).map((line) => line.split(': '))));
          response.end(stdout.subarray(end + 4));
        }
      );
      incoming.pipe(backend.stdin!);
    });
    const plane = await startControlPlane('gateway', {
      gitUpstreamOf: () => new URL(host.url),
      gitPolicy: { ...DEFAULT_EGRESS_POLICY, pushBranchPrefix: 'pengy/' }
    });
    const alice = await joinContainer(plane, 'alice');
    const address = `${plane.url}${CONTAINER_PATHS.git}/git.example/repo.git`;
    const signedIn = ['-c', `http.extraHeader=Authorization: ${alice.headers.authorization}`];

    await git(dir, 'init', 'work');
    const work = join(dir, 'work');
    writeFileSync(join(work, 'a'), 'a');
    await git(work, 'add', 'a');
    await git(work, 'commit', '-m', 'a');
    await git(work, ...signedIn, 'push', address, 'HEAD:refs/heads/pengy/one');
    await assert.rejects(git(work, ...signedIn, 'push', address, 'HEAD:refs/heads/main'), (error: Error & { stderr: string }) => {
      assert.match(error.stderr, /pengy\//);
      assert.match(error.stderr, /rejected/);

      return true;
    });
    const { stdout } = await git(work, ...signedIn, 'ls-remote', address);
    assert.match(stdout, /refs\/heads\/pengy\/one/);
    assert.doesNotMatch(stdout, /refs\/heads\/main/);
    await assert.rejects(git(work, 'ls-remote', address), /401|Authentication|terminal prompts/);
    assert.equal(await statusOf(alice.request(`${CONTAINER_PATHS.git}/git.example/repo.git/HEAD`)), 403);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a search key and a git account go to their own service and no other', async () => {
  const plane = await startControlPlane('gateway');
  const kept: Record<string, string> = { brave: 'b-key' };
  const store = { secret: (name: string) => kept[name], file: () => undefined };
  const find = (kind: string, id: string, target: string) => {
    return mainFeatures.find((feature) => feature.gatewaySecrets?.kind === kind)?.gatewaySecrets?.find({ id, target: new URL(target) }, store);
  };

  assert.deepEqual(find('feature', 'search', 'https://api.search.brave.com/res')?.headers, { 'x-subscription-token': 'b-key' });
  assert.equal(find('feature', 'search', 'https://api.exa.ai/search'), undefined);
  assert.equal(find('feature', 'search', 'https://evil.example/'), undefined);

  const alice = await joinContainer(plane, 'alice');
  const address = new URL(gatewayUrl(plane.url, 'git-account', 'github.com', 'https://api.github.com/user')).pathname;
  assert.equal(await statusOf(alice.request(address)), 403, 'no account was signed in to');

  const account = await plane.git.accounts.add('alice', { serverId: 'github', label: 'Work', method: 'token', secret: 'ghp_test' });
  assert.deepEqual(await plane.git.apiOriginsOf('alice', account), ['https://github.com', 'https://api.github.com', 'https://uploads.github.com']);
  const evilAddress = new URL(gatewayUrl(plane.url, 'git-account', 'github.com', 'https://evil.example/user')).pathname;
  assert.equal(await statusOf(alice.request(evilAddress)), 403, 'never sent to another origin');
});
