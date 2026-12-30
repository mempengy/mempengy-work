import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHybridCodeLookup } from '@mempengy/features/code-review/server/code-lookup';
import {
  detectGitRemotes,
  findFilesInRepo,
  hasLocalCommit,
  readLocalFileLines,
  readLocalFileRange,
  resolveLocalCommitSha,
  searchLocalRepo,
  WORKING_TREE_REF
} from '@mempengy/features/code-review/server/git-provider';
import { GitHubProvider } from '@mempengy/features/code-review/server/github-provider';
import { GitLabProvider } from '@mempengy/features/code-review/server/gitlab-provider';
import { RepoCacheManager } from '@mempengy/features/code-review/server/repo-cache';
import type { ReviewAuthManager } from '@mempengy/features/code-review/server/auth';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim();
}

function makeTempRepo(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'cr-cache-test-'));
  git(dir, 'init', '-b', 'main');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'etag.ts'), 'export function buildETag(system: string) {\n  return system;\n}\n', 'utf8');
  writeFileSync(join(dir, 'src', 'controller.ts'), 'import { buildETag } from "./etag";\nexport const handle = () => buildETag("ARBA");\n', 'utf8');
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'initial');

  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true })
  };
}

test('searchLocalRepo returns (no matches) on exit code 1 and searches exact ref', async () => {
  const repo = makeTempRepo();
  try {
    const initialSha = git(repo.dir, 'rev-parse', 'HEAD');
    // Modify working tree and commit on a new commit
    writeFileSync(join(repo.dir, 'src', 'etag.ts'), 'export function buildETag(system: string) {\n  return UNIQUE_V2_TOKEN + system;\n}\n', 'utf8');
    git(repo.dir, 'add', '.');
    git(repo.dir, 'commit', '-m', 'v2');

    // No matches must NOT throw
    const missing = await searchLocalRepo(repo.dir, 'DEFINITELY_NOT_PRESENT_XYZ', undefined, initialSha);
    assert.equal(missing, '(no matches)');

    // Exact ref must NOT see v2 token
    const v1Token = await searchLocalRepo(repo.dir, 'UNIQUE_V2_TOKEN', undefined, initialSha);
    assert.equal(v1Token, '(no matches)');

    // Default / latest commit DOES see v2 token
    const v2Token = await searchLocalRepo(repo.dir, 'UNIQUE_V2_TOKEN', undefined, git(repo.dir, 'rev-parse', 'HEAD'));
    assert.match(v2Token, /src\/etag\.ts:2:.*UNIQUE_V2_TOKEN/);

    // findFilesInRepo supports substring and glob
    const foundSub = await findFilesInRepo(repo.dir, 'controller', initialSha);
    assert.equal(foundSub, 'src/controller.ts');

    const foundGlob = await findFilesInRepo(repo.dir, '*.ts', initialSha);
    assert.match(foundGlob, /src\/controller\.ts/);
    assert.match(foundGlob, /src\/etag\.ts/);
  } finally {
    repo.cleanup();
  }
});

test('RepoCacheManager fetches shallow bare commit, reuses it on hit, and evicts idle repos', async () => {
  const remote = makeTempRepo();
  const cacheDir = mkdtempSync(join(tmpdir(), 'cr-bare-cache-'));
  try {
    const headSha = git(remote.dir, 'rev-parse', 'HEAD');
    const manager = new RepoCacheManager(cacheDir, { ttlMs: 1_000, maxRepos: 1 });

    // Coalesce concurrent requests
    const [first, second] = await Promise.all([
      manager.ensureSnapshot({ repoKey: 'test:repo1', cloneUrl: `file://${remote.dir}`, headSha }),
      manager.ensureSnapshot({ repoKey: 'test:repo1', cloneUrl: `file://${remote.dir}`, headSha })
    ]);
    assert.equal(first.bareRepoPath, second.bareRepoPath);
    assert.equal(first.commitSha, headSha);
    assert.equal(await hasLocalCommit(first.bareRepoPath, headSha), true);

    // Works identically with git-provider functions on the bare repo
    const grepOut = await searchLocalRepo(first.bareRepoPath, 'buildETag', undefined, headSha);
    assert.match(grepOut, /src\/controller\.ts/);
    assert.match(grepOut, /src\/etag\.ts/);

    const rangeOut = await readLocalFileRange(first.bareRepoPath, 'src/etag.ts', 1, 2, headSha);
    assert.match(rangeOut, /1 \| export function buildETag/);

    // Eviction respects active reader refcounts
    const secondRepo = await manager.ensureSnapshot({ repoKey: 'test:repo2', cloneUrl: `file://${remote.dir}`, headSha });
    await manager.withReader(first.bareRepoPath, async () => {
      await manager.withReader(secondRepo.bareRepoPath, async () => {
        await manager.pruneAsync();
        assert.equal(existsSync(first.bareRepoPath), true);
        assert.equal(existsSync(secondRepo.bareRepoPath), true);
      });
    });

    // Once released, maxRepos=1 evicts the older repo (repo1) and keeps the newer one (repo2)
    await manager.pruneAsync();
    assert.equal(existsSync(first.bareRepoPath), false);
    assert.equal(existsSync(secondRepo.bareRepoPath), true);
    manager.dispose();
  } finally {
    remote.cleanup();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('createHybridCodeLookup uses bare cache when headSha missing locally and never blocks readFileLines', async () => {
  const remote = makeTempRepo();
  const local = makeTempRepo();
  const cacheDir = mkdtempSync(join(tmpdir(), 'cr-hybrid-cache-'));
  try {
    // Commit on remote that does NOT exist in local
    writeFileSync(join(remote.dir, 'src', 'only_remote.ts'), 'export const REMOTE_MARKER = 42;\n', 'utf8');
    git(remote.dir, 'add', '.');
    git(remote.dir, 'commit', '-m', 'remote only');
    const remoteSha = git(remote.dir, 'rev-parse', 'HEAD');

    const manager = new RepoCacheManager(cacheDir);
    let readyBare: string | null = null;
    let remoteFetchCalls = 0;

    let releaseSync!: () => void;
    const syncGate = new Promise<void>((resolve) => {
      releaseSync = resolve;
    });

    const lookup = createHybridCodeLookup({
      localRepoPath: local.dir,
      headSha: remoteSha,
      ensureBareRepo: async () => {
        await syncGate;
        const result = await manager.ensureSnapshot({ repoKey: 'test:hybrid', cloneUrl: `file://${remote.dir}`, headSha: remoteSha });
        readyBare = result.bareRepoPath;

        return result.bareRepoPath;
      },
      getReadyBareRepo: () => readyBare,
      withRepoReader: (path, fn) => manager.withReader(path, fn),
      fetchRemoteFile: async () => {
        remoteFetchCalls++;

        return 'line1\nline2\n';
      },
      blameRemoteFile: async (path, start, end) => `abc1234 (Alice 2026-12-01 ${start}) blame:${path}:${end}`
    });

    // While syncGate is still pending, readFileLines must return immediately via fetchRemoteFile
    const lines = await lookup.readFileLines('src/only_remote.ts');
    assert.deepEqual(lines, ['line1', 'line2']);
    assert.equal(remoteFetchCalls, 1);

    // Subsequent call hits in-memory cache
    const linesCached = await lookup.readFileLines('src/only_remote.ts');
    assert.deepEqual(linesCached, ['line1', 'line2']);
    assert.equal(remoteFetchCalls, 1);

    // Blame routes to provider API since commit is not in local repo
    const blame = await lookup.blameFile('src/only_remote.ts', 1, 1);
    assert.match(blame, /abc1234 \(Alice 2026-12-01 1\)/);

    // Release sync and verify bare cache search works identically
    releaseSync();
    const hit = await lookup.searchCode('REMOTE_MARKER');
    assert.match(hit, /src\/only_remote\.ts:1:.*REMOTE_MARKER/);
    const fileHit = await lookup.findFiles('only_remote');
    assert.equal(fileHit, 'src/only_remote.ts');
    manager.dispose();
  } finally {
    remote.cleanup();
    local.cleanup();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('GitHubProvider and GitLabProvider format blame like git blame --date=short', async () => {
  const fakeAuth = {
    fetchFor: (_host: string, baseFetch: typeof fetch = fetch) => baseFetch,
    getGitLabServer: () => ({ id: 'gitlab.com', baseUrl: 'https://gitlab.com', label: 'gitlab.com' }),
    markNeedsReauth: () => undefined
  } as unknown as ReviewAuthManager;

  const github = new GitHubProvider(fakeAuth, (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/contents/')) {
      assert.equal((init?.headers as Record<string, string>)?.Accept, 'application/vnd.github.raw+json');

      return new Response('const a = 1;\nconst b = 2;\n', { status: 200 });
    }

    return new Response(
      JSON.stringify({
        data: {
          repository: {
            object: {
              blame: {
                ranges: [
                  { startingLine: 1, endingLine: 2, commit: { abbreviatedOid: 'deadbee', authoredDate: '2026-12-01T10:00:00Z', author: { name: 'Ada' } } }
                ]
              }
            }
          }
        }
      }),
      { status: 200 }
    );
  }) as typeof fetch);

  const ghBlame = await github.blameFile('org', 'repo', 'deadbeef', 'src/a.ts', 1, 2);
  assert.equal(ghBlame, 'deadbee (Ada 2026-12-01    1) const a = 1;\ndeadbee (Ada 2026-12-01    2) const b = 2;');

  const gitlab = new GitLabProvider(fakeAuth, (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes('/blame?')) {
      return new Response(
        JSON.stringify([
          {
            commit: { short_id: 'cafebab', author_name: 'Grace', authored_date: '2026-12-02T12:00:00Z' },
            lines: ['let x = 1;', 'let y = 2;']
          }
        ]),
        { status: 200 }
      );
    }

    return new Response('raw file content', { status: 200 });
  }) as typeof fetch);

  const glBlame = await gitlab.blameFile('gitlab.com', 'org/repo', 'cafebabe', 'src/b.ts', 10, 11);
  assert.equal(glBlame, 'cafebab (Grace 2026-12-02   10) let x = 1;\ncafebab (Grace 2026-12-02   11) let y = 2;');
});

test('detectGitRemotes reads origin and upstream and resolveLocalCommitSha resolves refs', async () => {
  const repo = makeTempRepo();
  try {
    git(repo.dir, 'remote', 'add', 'origin', 'git@github.com:fork-user/app.git');
    git(repo.dir, 'remote', 'add', 'upstream', 'https://github.com/acme/app.git');

    const remotes = await detectGitRemotes(repo.dir);
    assert.equal(remotes.length, 2);
    assert.equal(remotes[0].repoSlug, 'fork-user/app');
    assert.equal(remotes[1].repoSlug, 'acme/app');

    const sha = await resolveLocalCommitSha(repo.dir, 'HEAD');
    assert.ok(sha && /^[0-9a-f]{40}$/.test(sha));
    assert.equal(await resolveLocalCommitSha(repo.dir, 'nonexistent-ref-xyz'), null);
  } finally {
    repo.cleanup();
  }
});

test('GitHubProvider.findPullRequestByCommit matches open, merged, and diverged PRs by commit SHA', async () => {
  const fakeAuth = {
    fetchFor: (_host: string, baseFetch: typeof fetch = fetch) => baseFetch,
    markNeedsReauth: () => undefined
  } as unknown as ReviewAuthManager;

  const headSha = '1'.repeat(40);
  const mergeSha = '2'.repeat(40);
  const localUnpushedSha = '3'.repeat(40);
  const upstreamSha = '4'.repeat(40);

  const github = new GitHubProvider(fakeAuth, (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { variables?: { oid?: string } };
    const oid = body.variables?.oid;

    if (oid === headSha) {
      return new Response(
        JSON.stringify({
          data: {
            repository: {
              object: {
                associatedPullRequests: {
                  nodes: [
                    {
                      number: 10,
                      state: 'CLOSED',
                      title: 'Closed',
                      url: 'https://github.com/o/r/pull/10',
                      headRefOid: headSha,
                      baseRefOid: 'b',
                      headRefName: 'f',
                      baseRefName: 'main',
                      mergeCommit: null
                    },
                    {
                      number: 12,
                      state: 'OPEN',
                      title: 'Active PR',
                      url: 'https://github.com/o/r/pull/12',
                      headRefOid: headSha,
                      baseRefOid: 'b',
                      headRefName: 'f',
                      baseRefName: 'main',
                      mergeCommit: null
                    }
                  ]
                }
              }
            }
          }
        }),
        { status: 200 }
      );
    }

    if (oid === mergeSha) {
      return new Response(
        JSON.stringify({
          data: {
            repository: {
              object: {
                associatedPullRequests: {
                  nodes: [
                    {
                      number: 8,
                      state: 'MERGED',
                      title: 'Merged PR',
                      url: 'https://github.com/o/r/pull/8',
                      headRefOid: '9'.repeat(40),
                      baseRefOid: 'b',
                      headRefName: 'old',
                      baseRefName: 'main',
                      mergeCommit: { oid: mergeSha }
                    }
                  ]
                }
              }
            }
          }
        }),
        { status: 200 }
      );
    }

    if (oid === upstreamSha) {
      return new Response(
        JSON.stringify({
          data: {
            repository: {
              object: {
                associatedPullRequests: {
                  nodes: [
                    {
                      number: 15,
                      state: 'OPEN',
                      title: 'Upstream PR',
                      url: 'https://github.com/o/r/pull/15',
                      headRefOid: upstreamSha,
                      baseRefOid: 'b',
                      headRefName: 'feat',
                      baseRefName: 'main',
                      mergeCommit: null
                    }
                  ]
                }
              }
            }
          }
        }),
        { status: 200 }
      );
    }

    return new Response(JSON.stringify({ data: { repository: { object: null } } }), { status: 200 });
  }) as typeof fetch);

  const openMatch = await github.findPullRequestByCommit('o', 'r', headSha, { baseRef: 'main' });
  assert.equal(openMatch?.number, 12);
  assert.equal(openMatch?.state, 'open');
  assert.equal(openMatch?.matchKind, 'exact');

  const mergedMatch = await github.findPullRequestByCommit('o', 'r', mergeSha);
  assert.equal(mergedMatch?.number, 8);
  assert.equal(mergedMatch?.state, 'merged');
  assert.equal(mergedMatch?.matchKind, 'merged_commit');

  const divergedMatch = await github.findPullRequestByCommit('o', 'r', localUnpushedSha, { upstreamSha });
  assert.equal(divergedMatch?.number, 15);
  assert.equal(divergedMatch?.matchKind, 'branch_diverged');
});

test('GitLabProvider.findMergeRequestByCommit matches opened, squash-merged, and diverged MRs by commit SHA', async () => {
  const fakeAuth = {
    fetchFor: (_host: string, baseFetch: typeof fetch = fetch) => baseFetch,
    getGitLabServer: () => ({ id: 'gitlab.com', baseUrl: 'https://gitlab.com', label: 'gitlab.com' }),
    markNeedsReauth: () => undefined
  } as unknown as ReviewAuthManager;

  const headSha = 'a'.repeat(40);
  const squashSha = 'b'.repeat(40);
  const unpushedSha = 'c'.repeat(40);
  const upstreamSha = 'd'.repeat(40);

  const gitlab = new GitLabProvider(fakeAuth, (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes(`/commits/${headSha}/merge_requests`)) {
      return new Response(
        JSON.stringify([
          {
            id: 1,
            iid: 31,
            title: 'Closed MR',
            web_url: 'https://gitlab.com/g/p/-/merge_requests/31',
            state: 'closed',
            sha: headSha,
            source_branch: 'x',
            target_branch: 'main',
            updated_at: ''
          },
          {
            id: 2,
            iid: 32,
            title: 'Open MR',
            web_url: 'https://gitlab.com/g/p/-/merge_requests/32',
            state: 'opened',
            sha: headSha,
            source_branch: 'x',
            target_branch: 'main',
            updated_at: ''
          }
        ]),
        { status: 200 }
      );
    }

    if (u.includes(`/commits/${squashSha}/merge_requests`)) {
      return new Response(
        JSON.stringify([
          {
            id: 3,
            iid: 29,
            title: 'Squashed MR',
            web_url: 'https://gitlab.com/g/p/-/merge_requests/29',
            state: 'merged',
            sha: 'e'.repeat(40),
            squash_commit_sha: squashSha,
            source_branch: 'y',
            target_branch: 'main',
            updated_at: ''
          }
        ]),
        { status: 200 }
      );
    }

    if (u.includes(`/commits/${upstreamSha}/merge_requests`)) {
      return new Response(
        JSON.stringify([
          {
            id: 4,
            iid: 40,
            title: 'Upstream MR',
            web_url: 'https://gitlab.com/g/p/-/merge_requests/40',
            state: 'opened',
            sha: upstreamSha,
            source_branch: 'z',
            target_branch: 'main',
            updated_at: ''
          }
        ]),
        { status: 200 }
      );
    }

    return new Response(JSON.stringify([]), { status: 200 });
  }) as typeof fetch);

  const openMatch = await gitlab.findMergeRequestByCommit('gitlab.com', 'g/p', headSha, { baseRef: 'main' });
  assert.equal(openMatch?.number, 32);
  assert.equal(openMatch?.state, 'open');
  assert.equal(openMatch?.matchKind, 'exact');

  const mergedMatch = await gitlab.findMergeRequestByCommit('gitlab.com', 'g/p', squashSha);
  assert.equal(mergedMatch?.number, 29);
  assert.equal(mergedMatch?.state, 'merged');
  assert.equal(mergedMatch?.matchKind, 'merged_commit');

  const divergedMatch = await gitlab.findMergeRequestByCommit('gitlab.com', 'g/p', unpushedSha, { upstreamSha });
  assert.equal(divergedMatch?.number, 40);
  assert.equal(divergedMatch?.matchKind, 'branch_diverged');
});

test('readLocalFileRange and readLocalFileLines reject symlinks escaping the repository on WORKING_TREE_REF', async () => {
  const repo = makeTempRepo();
  const outsideDir = mkdtempSync(join(tmpdir(), 'cr-outside-'));
  try {
    const secretFile = join(outsideDir, 'secret.txt');
    writeFileSync(secretFile, 'TOP_SECRET_VALUE\n', 'utf8');
    symlinkSync(secretFile, join(repo.dir, 'escape.txt'));

    await assert.rejects(() => readLocalFileRange(repo.dir, 'escape.txt', 1, 5, WORKING_TREE_REF), /outside the repository/);
    await assert.rejects(() => readLocalFileLines(repo.dir, 'escape.txt', WORKING_TREE_REF), /outside the repository/);
  } finally {
    repo.cleanup();
    rmSync(outsideDir, { recursive: true, force: true });
  }
});
