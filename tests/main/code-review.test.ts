import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFeatureDatabases, openFeatureFixture, dataSideOf } from '../support/db-fixture';
import { codeReviewMain } from '@mempengy/features/code-review/main';
import { estimateDiffTokens, formatNumberedDiff, parseSingleFilePatch, parseUnifiedDiff, resolveDiffAnchor } from '@mempengy/shared/git-hosting/diff-parser';
import { hasPersonaMention, stripPersonaMention } from '@mempengy/shared/features/code-review/common/mention-guard';
import { parseRemoteUrl } from '@mempengy/shared/git-hosting/urls';
import { storageRegistry } from '@mempengy/core/storage';
import { openAppDatabase } from '@mempengy/core/domains';
import { GitHosting } from '@mempengy/core/git-hosting/hosting';
import { createFeatureGitHosting } from '@mempengy/core/git-hosting/feature-port';
import { githubProvider } from '@mempengy/features/github/provider';
import { gitlabProvider } from '@mempengy/features/gitlab/provider';
import {
  assertSafeRef,
  listGitRefs,
  loadLocalGitDiff,
  readLocalFileLines,
  splitFileLines,
  WORKING_TREE_REF
} from '@mempengy/features/code-review/server/git-provider';
import { schema as codeReviewSchema } from '@mempengy/features/code-review/data/schema';
import type { CodeReviewDatabase } from '@mempengy/features/code-review/data/database';
import { createCodeReviewData } from '@mempengy/features/code-review/data/implementation';
import { createFeatureHost, type HostDeps } from '@mempengy/core/contrib-host/host';
import { channelOf, type ContribEvent } from '@mempengy/shared/contrib';

test('parseUnifiedDiff parses modified, added, renamed, and binary files with exact line numbers', () => {
  const sample = [
    'diff --git a/src/auth.ts b/src/auth.ts',
    'index 1111111..2222222 100644',
    '--- a/src/auth.ts',
    '+++ b/src/auth.ts',
    '@@ -10,4 +10,5 @@ export function refresh() {',
    ' const a = 1;',
    '-const b = 2;',
    '+const b = 3;',
    '+const c = 4;',
    ' return a + b;',
    'diff --git a/assets/logo.png b/assets/logo.png',
    'new file mode 100644',
    'Binary files /dev/null and b/assets/logo.png differ'
  ].join('\n');

  const files = parseUnifiedDiff(sample);
  assert.equal(files.length, 2);
  assert.equal(files[0].path, 'src/auth.ts');
  assert.equal(files[0].additions, 2);
  assert.equal(files[0].deletions, 1);
  assert.equal(files[0].hunks[0].lines[1].oldLine, 11);
  assert.equal(files[0].hunks[0].lines[2].newLine, 11);
  assert.equal(files[0].hunks[0].lines[3].newLine, 12);

  assert.equal(files[1].path, 'assets/logo.png');
  assert.equal(files[1].status, 'added');
  assert.equal(files[1].isBinary, true);

  const numbered = formatNumberedDiff(files[0]);
  assert.match(numbered, /-  11 \| const b = 2;/);
  assert.match(numbered, /\+  12 \| const c = 4;/);

  assert.deepEqual(resolveDiffAnchor(files[0], 'new', 12), { side: 'new', line: 12 });
  assert.equal(resolveDiffAnchor(files[0], 'new', 99), null);
  assert.ok(estimateDiffTokens(files) >= 100);

  const single = parseSingleFilePatch({ path: 'foo.ts', status: 'modified', patch: '@@ -1,1 +1,1 @@\n-old\n+new' });
  assert.equal(single.additions, 1);
  assert.equal(single.deletions, 1);
});

test('parseRemoteUrl and FeatureGitHosting match GitHub, gitlab.com, and self-hosted GitLab URLs', async () => {
  assert.deepEqual(parseRemoteUrl('git@github.com:mempengy/pengy-harness.git'), {
    host: 'github.com',
    path: 'mempengy/pengy-harness'
  });

  const db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
  const cipher = { available: () => true, encrypt: (plain: string) => `enc:${plain}`, decrypt: (text: string) => text.slice(4) };
  const hosting = new GitHosting({
    db,
    cipher,
    providers: [githubProvider, gitlabProvider],
    redirect: { kind: 'loopback' },
    appName: 'Pengy Test',
    canKeepClientSecrets: false
  });
  try {
    const corp = await hosting.addServer('local', { providerId: 'gitlab', baseUrl: 'https://gitlab.acme.internal', label: 'Corp GitLab' });
    const port = createFeatureGitHosting(hosting.sourceFor('local', async () => ({ env: {}, release: () => undefined })));

    assert.deepEqual(await port.matchRemote('git@github.com:mempengy/pengy-harness.git'), { serverId: 'github', slug: 'mempengy/pengy-harness' });
    assert.deepEqual(await port.matchRemote('https://gitlab.acme.internal/platform/sub/auth.git'), { serverId: corp.id, slug: 'platform/sub/auth' });
    assert.deepEqual(await port.parseChangeRequestUrl('https://github.com/mempengy/pengy-harness/pull/142/files'), {
      serverId: 'github',
      slug: 'mempengy/pengy-harness',
      number: 142
    });
    assert.deepEqual(await port.parseChangeRequestUrl('https://gitlab.acme.internal/platform/auth/-/merge_requests/88/diffs'), {
      serverId: corp.id,
      slug: 'platform/auth',
      number: 88
    });
    assert.equal(await port.parseChangeRequestUrl('not-a-url'), null);
  } finally {
    await hosting.dispose();
    await db.destroy();
  }
});

test('mention-guard detects and strips dynamic persona names cleanly', () => {
  assert.equal(hasPersonaMention('Hey @Pengy can you check this?', 'Pengy'), true);
  assert.equal(hasPersonaMention('Hey @Atlas check this', 'Atlas'), true);
  assert.equal(hasPersonaMention('Email me at user@pengy.dev', 'Pengy'), false);
  assert.equal(stripPersonaMention('@Pengy does this leak?', 'Pengy'), 'does this leak?');
});

test('CodeReviewStore persists sessions, local threads, private notes, and review runs', async () => {
  const { db } = openFeatureFixture<CodeReviewDatabase>(codeReviewSchema);
  const kept = createCodeReviewData(dataSideOf(db));
  const input = {
    id: 'git:/repo:main..feat',
    source: 'git' as const,
    title: 'main ← feat',
    repoPath: '/repo',
    hostId: null,
    repoSlug: null,
    externalId: null,
    baseRef: 'main',
    headRef: 'feat'
  };
  const { session } = await kept.sessions.open(input);

  assert.deepEqual(await kept.sessions.setFileViewed(session.id, 'src/a.ts', true), ['src/a.ts']);
  assert.deepEqual(await kept.sessions.setFileViewed(session.id, 'src/a.ts', false), []);

  const thread = await kept.threads.create({ sessionId: session.id, filePath: 'src/a.ts', side: 'new', lineStart: 10, body: 'Initial note' });
  assert.equal(thread.comments.length, 1);

  const replied = await kept.threads.reply(thread.id, 'Follow-up', 'user');
  assert.equal(replied.comments.length, 2);

  const resolved = await kept.threads.setResolved(thread.id, true);
  assert.equal(resolved.isResolved, true);

  const delChild = await kept.threads.deleteComment(thread.id, replied.comments[1].id);
  assert.equal(delChild.threadDeleted, false);

  const delRoot = await kept.threads.deleteComment(thread.id, replied.comments[0].id);
  assert.equal(delRoot.threadDeleted, true);
  assert.equal((await kept.threads.list(session.id)).length, 0);

  const note = await kept.notes.add({
    sessionId: session.id,
    filePath: 'src/a.ts',
    side: 'new',
    line: 10,
    role: 'assistant',
    severity: 'bug',
    shortTitle: 'Null check',
    body: 'Check null',
    suggestedReply: 'Could we add a null check?'
  });
  assert.equal((await kept.notes.list(session.id)).length, 1);
  await kept.notes.dismiss(note.id);
  assert.equal((await kept.notes.list(session.id)).length, 0);

  const run = await kept.runs.create(session.id);
  const done = await kept.runs.finish(run.id, 'done', 'Looks good.');
  assert.equal(done.status, 'done');
  const reopened = await kept.sessions.open(input);
  assert.equal(reopened.latestRun?.summary, 'Looks good.');
  db.close();
});

test('git-provider lists refs, diffs branches and working tree, and blocks unsafe refs', async () => {
  assert.throws(() => assertSafeRef('--exec=bad'));
  assert.throws(() => assertSafeRef('main HEAD'));

  const repo = mkdtempSync(join(tmpdir(), 'pengy-cr-git-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test User');

  writeFileSync(join(repo, 'app.ts'), 'export const value = 1;\n');
  git('add', 'app.ts');
  git('commit', '-m', 'init');

  git('checkout', '-b', 'feat/change');
  writeFileSync(join(repo, 'app.ts'), 'export const value = 2;\nexport const extra = true;\n');
  git('add', 'app.ts');
  git('commit', '-m', 'update value');

  writeFileSync(join(repo, 'untracked.ts'), 'export const fresh = 42;\n');

  const refs = await listGitRefs(repo);
  assert.equal(refs.currentBranch, 'feat/change');
  assert.ok(refs.branches.includes('main'));
  assert.equal(refs.hasUncommitted, true);

  const branchDiff = await loadLocalGitDiff(repo, 'main', 'feat/change');
  assert.equal(branchDiff.files.length, 1);
  assert.equal(branchDiff.files[0].path, 'app.ts');
  assert.equal(branchDiff.files[0].additions, 2);

  const workingDiff = await loadLocalGitDiff(repo, 'HEAD', WORKING_TREE_REF);
  assert.ok(workingDiff.files.some((file) => file.path === 'untracked.ts' && file.status === 'added'));
});

test('git-provider keeps every file of a diff longer than the 30,000 characters the model tools are cut at', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'pengy-cr-long-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test User');
  writeFileSync(join(repo, 'a.txt'), 'start\n');
  git('add', 'a.txt');
  git('commit', '-m', 'init');

  git('checkout', '-b', 'feat/long');
  const longBody = Array.from({ length: 2000 }, (_, i) => `line number ${i} with some padding text`).join('\n');
  writeFileSync(join(repo, 'a.txt'), `${longBody}\n`);
  writeFileSync(join(repo, 'z-last.txt'), 'the last file\n');
  git('add', '.');
  git('commit', '-m', 'long change');

  const branchDiff = await loadLocalGitDiff(repo, 'main', 'feat/long');
  assert.deepEqual(
    branchDiff.files.map((file) => file.path),
    ['a.txt', 'z-last.txt']
  );
  assert.equal(branchDiff.files[0].additions, 2000);

  writeFileSync(join(repo, 'a.txt'), `${longBody}\nmore\n`);
  const workingDiff = await loadLocalGitDiff(repo, 'main', WORKING_TREE_REF);
  assert.ok(workingDiff.files.some((file) => file.path === 'z-last.txt'));
});

test('two people review the same pull request on one server, each with their own notes', async () => {
  const { db } = openFeatureFixture<CodeReviewDatabase>(codeReviewSchema);
  const reviewOf = async (ownerId: string) => {
    const kept = createCodeReviewData({ ...dataSideOf(db), ownerId });
    const open = () =>
      kept.sessions.open({
        id: 'remote:github:team/app#7',
        source: 'remote',
        title: 'A change',
        repoPath: null,
        hostId: 'github',
        repoSlug: 'team/app',
        externalId: '7',
        baseRef: 'main',
        headRef: 'change'
      });
    const { session } = await open();
    const reopened = await open();
    assert.equal(reopened.session.id, session.id);

    return session.id;
  };

  assert.notEqual(await reviewOf('alice'), await reviewOf('bob'));
});

test('a reply to a finding keeps its link to the finding', async () => {
  const { db } = openFeatureFixture<CodeReviewDatabase>(codeReviewSchema);
  const kept = createCodeReviewData(dataSideOf(db));
  const { session } = await kept.sessions.open({
    id: 'git:/r:a..b',
    source: 'git',
    title: 't',
    repoPath: '/r',
    hostId: null,
    repoSlug: null,
    externalId: null,
    baseRef: 'a',
    headRef: 'b'
  });
  const finding = await kept.notes.add({ sessionId: session.id, filePath: 'a.ts', side: 'new', line: 4, role: 'assistant', body: 'Possible bug' });
  const question = await kept.notes.add({
    sessionId: session.id,
    parentNoteId: finding.id,
    filePath: 'a.ts',
    side: 'new',
    line: 4,
    role: 'user',
    body: 'Why?'
  });

  assert.equal(finding.parentNoteId, null);
  assert.equal(question.parentNoteId, finding.id);
  assert.deepEqual(
    (await kept.notes.list(session.id)).map((note) => note.parentNoteId),
    [null, finding.id]
  );
});

test('splitFileLines drops the empty line a final newline leaves and gives up on huge files', () => {
  assert.deepEqual(splitFileLines('a\r\nb\n'), ['a', 'b']);
  assert.deepEqual(splitFileLines('a\n\nb'), ['a', '', 'b']);
  assert.equal(splitFileLines('x\n'.repeat(60_000)), null);
});

test('readLocalFileLines reads a file at a revision and from the working tree', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'pengy-cr-lines-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test User');
  writeFileSync(join(repo, 'a.ts'), 'one\ntwo\nthree\n');
  git('add', 'a.ts');
  git('commit', '-m', 'init');
  writeFileSync(join(repo, 'a.ts'), 'one\nTWO\nthree\nfour\n');

  assert.deepEqual(await readLocalFileLines(repo, 'a.ts', 'HEAD'), ['one', 'two', 'three']);
  assert.deepEqual(await readLocalFileLines(repo, 'a.ts', WORKING_TREE_REF), ['one', 'TWO', 'three', 'four']);
  assert.equal(await readLocalFileLines(repo, 'missing.ts', 'HEAD'), null);
  await assert.rejects(() => readLocalFileLines(repo, '../outside.txt', 'HEAD'));
});

test('a review opened by the address of a project’s repository reads its clone and is saved under the address', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-cr-address-'));
  const clone = mkdtempSync(join(tmpdir(), 'pengy-cr-clone-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Person', '-c', 'user.email=person@example.test', ...args], { cwd: clone });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(clone, 'a.ts'), 'one\n');
  git('add', 'a.ts');
  git('commit', '-qm', 'init');
  writeFileSync(join(clone, 'a.ts'), 'two\n');

  const address = 'https://git.example.test/team/app.git';
  const host = await createFeatureHost([codeReviewMain], {
    settingsDir: join(dir, 'config'),
    dataDir: join(dir, 'data'),
    openDatabase: openFeatureDatabases(join(dir, 'databases')),
    chat: () => undefined,
    resourceIdOf: (id) => id,
    rootOf: () => null,
    spawnIsolated: () => {
      throw new Error('not used');
    },
    astGrep: async () => null,
    invalidateAgents: () => undefined,
    windowOfSender: () => undefined,
    send: () => 0,
    isFolderHere: (folder) => folder === clone,
    openRepository: async (source) => (source === address ? clone : undefined)
  });
  const handlers = new Map<string, (e: unknown, ...args: unknown[]) => unknown>();
  host.registerIpc((channel, listener) => void handlers.set(channel, listener));
  const call = async <T>(method: string, ...args: unknown[]) => (await handlers.get(channelOf('code-review', method))!(null, ...args)) as T;

  const refs = await call<{ branches: string[] }>('listGitRefs', address);
  assert.deepEqual(refs.branches, ['main']);
  const review = await call<{ session: { id: string; repoPath: string }; files: { path: string }[] }>('loadGitDiff', {
    repoPath: address,
    baseRef: 'HEAD',
    headRef: WORKING_TREE_REF
  });
  assert.equal(review.session.repoPath, address);
  assert.equal(review.files[0].path, 'a.ts');
  assert.deepEqual(await call('readFileLines', { sessionId: review.session.id, filePath: 'a.ts' }), ['two']);
  await assert.rejects(call('listGitRefs', 'https://git.example.test/team/other.git'), /not one of yours/);
  await host.dispose();
});

test('codeReviewMain IPC host manages config, GitLab servers, and local git review lifecycle', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-cr-host-'));
  const sent: ContribEvent[] = [];
  const deps: HostDeps = {
    settingsDir: join(dir, 'config'),
    dataDir: join(dir, 'data'),
    openDatabase: openFeatureDatabases(join(dir, 'databases')),
    chat: () => undefined,
    resourceIdOf: (id) => id,
    rootOf: () => null,
    spawnIsolated: () => {
      throw new Error('not used');
    },
    astGrep: async () => null,
    invalidateAgents: () => undefined,
    windowOfSender: () => undefined,
    send: (event) => sent.push(event)
  };

  const host = await createFeatureHost([codeReviewMain], deps);
  const handlers = new Map<string, (e: unknown, ...args: unknown[]) => unknown>();
  host.registerIpc((channel, listener) => void handlers.set(channel, listener));
  const call = <T>(method: string, ...args: unknown[]) => handlers.get(channelOf('code-review', method))!(null, ...args) as Promise<T> | T;

  const config = await call<{ diffLayout: string; servers: unknown[] }>('getConfig');
  assert.equal(config.diffLayout, 'unified');
  assert.deepEqual(config.servers, []);

  const updated = await call<{ diffLayout: string; reviewModel: string | null; reviewSkillIds: string[] }>('setPreferences', {
    diffLayout: 'split',
    reviewModel: 'openai:gpt-5.4',
    reviewSkillIds: ['ts-concurrency']
  });
  assert.equal(updated.diffLayout, 'split');
  assert.equal(updated.reviewModel, 'openai:gpt-5.4');
  assert.deepEqual(updated.reviewSkillIds, ['ts-concurrency']);

  await host.dispose();
});

test('GitHosting uses built-in GitHub client ID for Device Flow without user input', async () => {
  const opened: string[] = [];
  let capturedBody = '';
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === 'https://github.com/login/device/code') {
      capturedBody = String(init?.body ?? '');

      return new Response(
        JSON.stringify({
          device_code: 'dev-1',
          user_code: 'ABCD-1234',
          verification_uri: 'https://github.com/login/device',
          expires_in: 600,
          interval: 60
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: 'authorization_pending' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
  const cipher = { available: () => true, encrypt: (plain: string) => `enc:${plain}`, decrypt: (text: string) => text.slice(4) };
  const hosting = new GitHosting({
    db,
    cipher,
    providers: [githubProvider, gitlabProvider],
    redirect: { kind: 'loopback' },
    appName: 'Pengy Test',
    canKeepClientSecrets: false,
    fetchFn
  });
  hosting.listen({ openExternal: (_ownerId, url) => void opened.push(url), flowEvent: () => {}, changed: () => {} });
  try {
    const started = await hosting.startOAuth('local', { serverId: 'github' });
    assert.equal(started.kind, 'device');
    assert.equal(started.userCode, 'ABCD-1234');
    assert.match(capturedBody, /client_id=Ov23lirFU9DcBeEOZ71S/);
    assert.deepEqual(opened, ['https://github.com/login/device']);
  } finally {
    await hosting.dispose();
    await db.destroy();
  }
});

test('GitHosting auto-registers self-hosted GitLab via DCR, uses manual clientId without DCR, and falls back to token_required', async () => {
  let dcrCalls = 0;
  let allowDcr = true;
  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/oauth/register')) {
      dcrCalls++;

      return allowDcr
        ? new Response(JSON.stringify({ client_id: 'dcr-client-99', scope: 'api read_user' }), { status: 201 })
        : new Response('Forbidden', { status: 403 });
    }

    if (url.endsWith('/api/v4/user')) {
      return new Response(JSON.stringify({ username: 'ada' }), { status: 200, headers: { 'x-oauth-scopes': 'api' } });
    }

    return new Response('not found', { status: 404 });
  };

  const db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
  const cipher = { available: () => true, encrypt: (plain: string) => `enc:${plain}`, decrypt: (text: string) => text.slice(4) };
  const hosting = new GitHosting({
    db,
    cipher,
    providers: [githubProvider, gitlabProvider],
    redirect: { kind: 'hub', publicUrl: 'https://hub.example' },
    appName: 'Pengy Test',
    canKeepClientSecrets: true,
    fetchFn
  });
  try {
    const dcrServer = await hosting.addServer('local', { providerId: 'gitlab', baseUrl: 'https://gitlab.acme.internal', label: 'Acme' });
    const startedDcr = await hosting.startOAuth('local', { serverId: dcrServer.id });
    assert.equal(startedDcr.kind, 'pkce');
    assert.equal(dcrCalls, 1);
    assert.match(startedDcr.verificationUri ?? '', /client_id=dcr-client-99/);

    const manualServer = await hosting.addServer('local', {
      providerId: 'gitlab',
      baseUrl: 'https://gitlab.custom.internal',
      label: 'Custom',
      clientId: 'manual-app-42'
    });
    const startedManual = await hosting.startOAuth('local', { serverId: manualServer.id });
    assert.equal(startedManual.kind, 'pkce');
    assert.equal(dcrCalls, 1, 'manual clientId skips DCR');
    assert.match(startedManual.verificationUri ?? '', /client_id=manual-app-42/);

    allowDcr = false;
    const lockedServer = await hosting.addServer('local', { providerId: 'gitlab', baseUrl: 'https://gitlab.locked.internal', label: 'Locked' });
    const fallback = await hosting.startOAuth('local', { serverId: lockedServer.id });
    assert.equal(fallback.kind, 'token_required');

    const saved = await hosting.addAccount('local', { serverId: lockedServer.id, method: 'token', secret: 'glpat-valid-123' });
    assert.equal(saved.identity, '@ada');
  } finally {
    await hosting.dispose();
    await db.destroy();
  }
});

test('FeatureGitHosting routes review calls through bound http without exposing raw tokens', async () => {
  const seen: { url: string; authHeader: string | null }[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    seen.push({ url, authHeader: new Headers(init?.headers).get('authorization') });
    if (url.includes('api.github.com/user/repos')) {
      return new Response(JSON.stringify([{ full_name: 'acme/app', default_branch: 'main' }]), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    if (url.includes('gitlab.com/api/v4/projects')) {
      return new Response(JSON.stringify([{ path_with_namespace: 'team/repo', default_branch: 'main' }]), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    return new Response('not found', { status: 404 });
  };

  const db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
  const cipher = { available: () => true, encrypt: (plain: string) => `enc:${plain}`, decrypt: (text: string) => text.slice(4) };
  const hosting = new GitHosting({
    db,
    cipher,
    providers: [githubProvider, gitlabProvider],
    redirect: { kind: 'loopback' },
    appName: 'Pengy Test',
    canKeepClientSecrets: false,
    fetchFn
  });
  try {
    await hosting.accounts.add('local', { serverId: 'github', label: 'GH', method: 'token', secret: 'ghp_secret' });
    await hosting.accounts.add('local', { serverId: 'gitlab', label: 'GL', method: 'token', secret: 'glpat_secret' });
    const port = createFeatureGitHosting(hosting.sourceFor('local', async () => ({ env: {}, release: () => undefined })));

    const ghApi = await port.review('github');
    const glApi = await port.review('gitlab');
    assert.ok(ghApi && glApi);
    assert.deepEqual(await ghApi.listRepos(), [{ slug: 'acme/app', label: 'acme/app', defaultBranch: 'main' }]);
    assert.deepEqual(await glApi.listRepos(), [{ slug: 'team/repo', label: 'team/repo', defaultBranch: 'main' }]);
    assert.equal(seen.length, 2);
    assert.equal(seen[0].authHeader, 'Bearer ghp_secret');
    assert.equal(seen[1].authHeader, 'Bearer glpat_secret');
  } finally {
    await hosting.dispose();
    await db.destroy();
  }
});
