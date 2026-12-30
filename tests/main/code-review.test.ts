import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFeatureDatabases, openFeatureFixture, dataSideOf } from '../support/db-fixture';
import { codeReviewMain } from '@mempengy/features/code-review/main';
import {
  estimateDiffTokens,
  formatNumberedDiff,
  parseSingleFilePatch,
  parseUnifiedDiff,
  resolveDiffAnchor
} from '@mempengy/shared/features/code-review/common/diff-parser';
import { hasPersonaMention, stripPersonaMention } from '@mempengy/shared/features/code-review/common/mention-guard';
import { parseGitRemoteUrl, parseReviewUrl } from '@mempengy/shared/features/code-review/common/remote-url';
import { createFeatureGitAuth, GitAuthService } from '@mempengy/core/git-auth';
import type { GitCredential, GitCredentials } from '@mempengy/core/git-credentials';
import { DEFAULT_EGRESS_POLICY } from '@mempengy/core/git-egress/egress';
import { ReviewAuthManager } from '@mempengy/features/code-review/server/auth';
import { GitHubProvider } from '@mempengy/features/code-review/server/github-provider';
import { GitLabProvider } from '@mempengy/features/code-review/server/gitlab-provider';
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

test('parseGitRemoteUrl and parseReviewUrl handle GitHub, gitlab.com, and self-hosted GitLab', () => {
  assert.deepEqual(parseGitRemoteUrl('git@github.com:mempengy/pengy-harness.git'), {
    source: 'github',
    host: 'github.com',
    repoSlug: 'mempengy/pengy-harness'
  });

  assert.deepEqual(parseGitRemoteUrl('https://gitlab.acme.internal/platform/sub/auth.git', ['https://gitlab.acme.internal']), {
    source: 'gitlab',
    host: 'gitlab.acme.internal',
    repoSlug: 'platform/sub/auth'
  });

  assert.deepEqual(parseReviewUrl('https://github.com/mempengy/pengy-harness/pull/142/files'), {
    source: 'github',
    owner: 'mempengy',
    repo: 'pengy-harness',
    number: 142
  });

  assert.deepEqual(parseReviewUrl('https://gitlab.acme.internal/platform/auth/-/merge_requests/88/diffs'), {
    source: 'gitlab',
    baseUrl: 'https://gitlab.acme.internal',
    host: 'gitlab.acme.internal',
    projectPath: 'platform/auth',
    iid: 88
  });

  assert.equal(parseReviewUrl('not-a-url'), null);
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
        id: 'gh:team/app#7',
        source: 'github',
        title: 'A change',
        repoPath: null,
        hostId: 'github.com',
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

  const config = await call<{ diffLayout: string; gitlabServers: { id: string }[] }>('getConfig');
  assert.equal(config.diffLayout, 'unified');
  assert.equal(config.gitlabServers[0].id, 'gitlab.com');

  const servers = await call<{ id: string; baseUrl: string }[]>('saveGitLabServer', {
    baseUrl: 'https://gitlab.acme.internal'
  });
  assert.ok(servers.some((server) => server.baseUrl === 'https://gitlab.acme.internal'));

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

function createMockAuthContext() {
  let settings: unknown = undefined;
  const secrets = new Map<string, string>();
  const opened: string[] = [];
  const pushed: { event: string; payload: unknown }[] = [];

  return {
    opened,
    pushed,
    context: {
      settings: {
        read: <T>(fallback: T): T => (settings === undefined ? fallback : (settings as T)),
        write: (value: unknown) => {
          settings = value;
        }
      },
      secrets: {
        get: (key: string) => secrets.get(key),
        set: (key: string, value: string) => {
          secrets.set(key, value);
        },
        remove: (key: string) => {
          secrets.delete(key);
        }
      },
      openExternal: (url: string) => {
        opened.push(url);
      },
      push: (_contract: unknown, event: string, payload: unknown) => {
        pushed.push({ event, payload });
      }
    }
  };
}

test('ReviewAuthManager uses built-in GitHub client ID for Device Flow without user input', async () => {
  const { opened } = createMockAuthContext();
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

  const rows = new Map<string, { credential: GitCredential; secret: string; refreshToken: string; expiresAt: number | null }>();
  let seq = 1;
  const credentials = {
    canStore: () => true,
    setSecretResolver: () => {},
    list: async () => [...rows.values()].map((entry) => ({ ...entry.credential })),
    get: async (_ownerId: string, id: string) => rows.get(id)?.credential ?? null,
    getDecrypted: async (_ownerId: string, id: string) => rows.get(id) ?? null,
    add: async (_ownerId: string, input: Parameters<GitCredentials['add']>[1]) => {
      const id = `c-${seq++}`;
      const credential: GitCredential = {
        id,
        label: input.label,
        kind: input.kind,
        authMethod: input.authMethod ?? 'pat',
        host: input.host,
        baseUrl: input.baseUrl ?? '',
        pathPrefix: input.pathPrefix ?? '',
        username: input.username ?? '',
        account: input.account ?? '',
        scopes: input.scopes ?? '',
        ...(input.clientId ? { clientId: input.clientId } : {}),
        isAutoApproved: false,
        needsSignIn: false,
        createdAt: Date.now()
      };
      rows.set(id, { credential, secret: input.secret, refreshToken: input.refreshToken ?? '', expiresAt: input.expiresAt ?? null });

      return credential;
    },
    update: async (_ownerId: string, id: string) => rows.get(id)?.credential ?? null,
    markNeedsSignIn: async () => {},
    find: async (_ownerId: string, host: string) =>
      [...rows.values()].map((entry) => entry.credential).find((credential) => credential.host === host && !credential.needsSignIn) ?? null
  } as unknown as GitCredentials;

  const gitAuth = new GitAuthService({
    credentials,
    policy: DEFAULT_EGRESS_POLICY,
    openExternal: (_ownerId, url) => void opened.push(url),
    pushFlowEvent: () => {},
    pushChanged: () => {},
    changed: async () => {},
    fetchFn
  });
  try {
    const started = await gitAuth.startOAuth('local', { kind: 'github' });
    assert.equal(started.kind, 'device');
    assert.equal(started.userCode, 'ABCD-1234');
    assert.match(capturedBody, /client_id=Ov23lirFU9DcBeEOZ71S/);
    assert.deepEqual(opened, ['https://github.com/login/device']);
  } finally {
    await gitAuth.dispose();
  }
});

test('GitAuthService auto-registers self-hosted GitLab via DCR', async () => {
  const opened: string[] = [];
  let dcrCalls = 0;
  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    if (url === 'https://gitlab.acme.internal/.well-known/oauth-authorization-server') {
      return new Response(JSON.stringify({ registration_endpoint: 'https://gitlab.acme.internal/oauth/register' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    if (url === 'https://gitlab.acme.internal/oauth/register') {
      dcrCalls += 1;

      return new Response(JSON.stringify({ client_id: 'dcr-client-999' }), {
        status: 201,
        headers: { 'content-type': 'application/json' }
      });
    }

    return new Response('{}', { status: 404 });
  };

  const credentials = {
    canStore: () => true,
    setSecretResolver: () => {},
    list: async () => [],
    get: async () => null
  } as unknown as GitCredentials;
  const gitAuth = new GitAuthService({
    credentials,
    policy: DEFAULT_EGRESS_POLICY,
    openExternal: (_ownerId, url) => void opened.push(url),
    pushFlowEvent: () => {},
    pushChanged: () => {},
    changed: async () => {},
    fetchFn
  });
  try {
    const started = await gitAuth.startOAuth('local', { kind: 'gitlab', host: 'gitlab.acme.internal', baseUrl: 'https://gitlab.acme.internal' });
    assert.equal(started.kind, 'pkce');
    assert.equal(dcrCalls, 1);
    assert.match(started.verificationUri ?? '', /client_id=dcr-client-999/);
    assert.equal(opened.length, 1);
  } finally {
    await gitAuth.dispose();
  }
});

test('GitAuthService falls back to pat_required when self-hosted GitLab disables DCR and verifies PAT sign-in', async () => {
  const { context } = createMockAuthContext();
  const rows = new Map<string, { credential: GitCredential; secret: string; refreshToken: string; expiresAt: number | null }>();
  let seq = 1;
  const credentials = {
    canStore: () => true,
    setSecretResolver: () => {},
    list: async () => [...rows.values()].map((entry) => ({ ...entry.credential })),
    get: async (_ownerId: string, id: string) => rows.get(id)?.credential ?? null,
    getDecrypted: async (_ownerId: string, id: string) => rows.get(id) ?? null,
    add: async (_ownerId: string, input: Parameters<GitCredentials['add']>[1]) => {
      const id = `c-${seq++}`;
      const credential: GitCredential = {
        id,
        label: input.label,
        kind: input.kind,
        authMethod: input.authMethod ?? 'pat',
        host: input.host,
        baseUrl: input.baseUrl ?? '',
        pathPrefix: input.pathPrefix ?? '',
        username: input.username ?? '',
        account: input.account ?? '',
        scopes: input.scopes ?? '',
        isAutoApproved: false,
        needsSignIn: false,
        createdAt: Date.now()
      };
      rows.set(id, { credential, secret: input.secret, refreshToken: '', expiresAt: null });

      return credential;
    },
    find: async (_ownerId: string, host: string) =>
      [...rows.values()].map((entry) => entry.credential).find((credential) => credential.host === host && !credential.needsSignIn) ?? null
  } as unknown as GitCredentials;

  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === 'https://gitlab.locked.internal/api/v4/user') {
      const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (authHeader === 'Bearer glpat-valid-123') {
        return new Response(JSON.stringify({ username: 'ada' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      return new Response('Unauthorized', { status: 401 });
    }

    return new Response('Forbidden', { status: 403 });
  };

  const gitAuth = new GitAuthService({
    credentials,
    policy: DEFAULT_EGRESS_POLICY,
    openExternal: () => {},
    pushFlowEvent: () => {},
    pushChanged: () => {},
    changed: async () => {},
    fetchFn
  });
  const auth = new ReviewAuthManager({ settings: context.settings, gitAuth: createFeatureGitAuth('local', credentials, gitAuth) });
  try {
    await auth.saveGitLabServer({ baseUrl: 'https://gitlab.locked.internal' });
    const started = await gitAuth.startOAuth('local', { kind: 'gitlab', host: 'gitlab.locked.internal', baseUrl: 'https://gitlab.locked.internal' });
    assert.equal(started.kind, 'pat_required');
    assert.ok(started.reason);

    const bad = await gitAuth.verifyRawToken('gitlab', 'gitlab.locked.internal', 'https://gitlab.locked.internal', 'glpat-bad');
    assert.equal(bad.isValid, false);

    const good = await gitAuth.verifyRawToken('gitlab', 'gitlab.locked.internal', 'https://gitlab.locked.internal', 'glpat-valid-123');
    assert.equal(good.isValid, true);
    assert.equal(good.account, '@ada');
    await credentials.add('local', {
      label: 'gitlab.locked.internal',
      kind: 'gitlab',
      host: 'gitlab.locked.internal',
      baseUrl: 'https://gitlab.locked.internal',
      secret: 'glpat-valid-123',
      account: good.account
    });

    const config = await auth.getConfigView();
    const target = config.gitlabServers.find((server) => server.id === 'gitlab.locked.internal');
    assert.equal(target?.auth.isConnected, true);
    assert.equal(target?.auth.account, '@ada');
    assert.equal(await auth.requireGitLabToken('gitlab.locked.internal'), 'glpat-valid-123');
  } finally {
    await gitAuth.dispose();
  }
});

test('GitAuthService uses manual Application ID on self-hosted GitLab without calling DCR', async () => {
  const opened: string[] = [];
  let fetchCalled = false;
  const fetchFn: typeof fetch = async () => {
    fetchCalled = true;

    return new Response('Forbidden', { status: 403 });
  };

  const credentials = {
    canStore: () => true,
    setSecretResolver: () => {},
    list: async () => [],
    get: async () => null
  } as unknown as GitCredentials;
  const gitAuth = new GitAuthService({
    credentials,
    policy: DEFAULT_EGRESS_POLICY,
    openExternal: (_ownerId, url) => void opened.push(url),
    pushFlowEvent: () => {},
    pushChanged: () => {},
    changed: async () => {},
    fetchFn
  });
  try {
    const started = await gitAuth.startOAuth('local', {
      kind: 'gitlab',
      host: 'gitlab.custom.internal',
      baseUrl: 'https://gitlab.custom.internal',
      clientId: 'manual-app-42'
    });
    assert.equal(started.kind, 'pkce');
    assert.equal(fetchCalled, false);
    assert.match(started.verificationUri ?? '', /client_id=manual-app-42/);
    assert.equal(opened.length, 1);
  } finally {
    await gitAuth.dispose();
  }
});

test('GitHubProvider and GitLabProvider route API calls through gitAuth.fetchFor without raw tokens in containers', async () => {
  const seen: { host: string; url: string; authHeader: string | null }[] = [];
  const auth = new ReviewAuthManager({
    settings: { read: (defaults) => defaults, write: () => {} },
    gitAuth: {
      list: async () => [],
      tokenFor: async () => null,
      tokenById: async () => null,
      markNeedsSignIn: async () => {},
      fetchFor: (host) => async (input, init) => {
        const headers = new Headers(init?.headers);
        seen.push({ host, url: String(input), authHeader: headers.get('authorization') });
        if (host === 'github.com') {
          return new Response(JSON.stringify([{ full_name: 'acme/app', default_branch: 'main' }]), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }

        return new Response(JSON.stringify([{ path_with_namespace: 'team/repo', default_branch: 'main' }]), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
    }
  });

  const github = new GitHubProvider(auth);
  const repos = await github.listRepos();
  assert.deepEqual(repos, [{ slug: 'acme/app', label: 'acme/app', defaultBranch: 'main' }]);

  const gitlab = new GitLabProvider(auth);
  const projects = await gitlab.listProjects('gitlab.com');
  assert.deepEqual(projects, [{ slug: 'team/repo', label: 'team/repo', defaultBranch: 'main' }]);

  assert.equal(await auth.gitCloneAuthHeader('github'), undefined);
  assert.equal(await auth.gitCloneAuthHeader('gitlab', 'gitlab.com'), undefined);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].host, 'github.com');
  assert.match(seen[0].url, /^https:\/\/api\.github\.com\/user\/repos/);
  assert.equal(seen[0].authHeader, null);
  assert.equal(seen[1].host, 'gitlab.com');
  assert.match(seen[1].url, /^https:\/\/gitlab\.com\/api\/v4\/projects/);
  assert.equal(seen[1].authHeader, null);
});
