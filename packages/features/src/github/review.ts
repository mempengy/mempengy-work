// GitHub's review API for code review: pull requests, their review threads, files at a commit and blame. Every call is given a client that
// the core already signed in, for github.com or a GitHub Enterprise server.
import {
  parseSingleFilePatch,
  type ChangeRequestMatch,
  type ChangeRequestSummary,
  type CommentThread,
  type DiffFileStatus,
  type GitHttp,
  type GitReviewApi,
  type GitServer,
  type RepoRef
} from '@mempengy/feature-api/main';
import { githubApiBase, githubGraphqlUrl } from './urls';

interface GitHubFileDto {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

interface GitHubPrDto {
  id: number;
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state?: string;
  merged?: boolean;
  merged_at?: string | null;
  draft?: boolean;
  updated_at: string;
  comments?: number;
  review_comments?: number;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  user?: { login?: string };
  base: { ref: string; sha: string; repo?: { full_name?: string } };
  head: { ref: string; sha: string };
}

interface GitHubGraphQLThreadNode {
  id: string;
  isResolved: boolean;
  path: string;
  line: number | null;
  originalLine: number | null;
  diffSide: 'LEFT' | 'RIGHT';
  comments: {
    nodes: {
      id: string;
      databaseId: number;
      body: string;
      createdAt: string;
      authorAssociation?: string;
      author?: { login?: string } | null;
    }[];
  };
}

interface AssociatedPull {
  number: number;
  state: string;
  title: string;
  url: string;
  headRefOid: string;
  baseRefOid: string;
  headRefName: string;
  baseRefName: string;
  mergeCommit?: { oid: string } | null;
}

const ASSOCIATED_PULLS = `
  query($owner: String!, $repo: String!, $oid: GitObjectID!) {
    repository(owner: $owner, name: $repo) {
      object(oid: $oid) {
        ... on Commit {
          associatedPullRequests(first: 10) {
            nodes { number state title url headRefOid baseRefOid headRefName baseRefName mergeCommit { oid } }
          }
        }
      }
    }
  }
`;

const REVIEW_THREADS = `
  query($owner: String!, $repo: String!, $number: Int!) {
    viewer { login }
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        reviewThreads(first: 100) {
          nodes {
            id isResolved path line originalLine diffSide
            comments(first: 50) { nodes { id databaseId body createdAt authorAssociation author { login } } }
          }
        }
      }
    }
  }
`;

const BLAME = `
  query($owner: String!, $repo: String!, $expr: String!, $path: String!) {
    repository(owner: $owner, name: $repo) {
      object(expression: $expr) {
        ... on Commit {
          blame(path: $path) {
            ranges { startingLine endingLine commit { abbreviatedOid authoredDate author { name } } }
          }
        }
      }
    }
  }
`;

function mapStatus(status: string): DiffFileStatus {
  if (status === 'added') {
    return 'added';
  }

  if (status === 'removed') {
    return 'deleted';
  }

  if (status === 'renamed') {
    return 'renamed';
  }

  return 'modified';
}

function partsOf(slug: string): { owner: string; repo: string } {
  const [owner, repo] = slug.split('/');
  if (!owner || !repo) {
    throw new Error(`A GitHub repository is named owner/name, not "${slug}".`);
  }

  return { owner, repo };
}

/** GitHub's REST and GraphQL APIs for one server, over a signed-in client. */
class GitHubApi {
  constructor(
    private readonly http: GitHttp,
    private readonly server: GitServer
  ) {}

  async rest<Result = unknown>(path: string, init: RequestInit = {}): Promise<Result> {
    const response = await this.send(path, init, 'application/vnd.github+json');
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`GitHub API error (${response.status}): ${text.slice(0, 240)}`);
    }

    if (response.status === 204) {
      return undefined as Result;
    }

    return (await response.json()) as Result;
  }

  /** A file's raw text, or an empty string when there is none at that ref. */
  async raw(path: string): Promise<string> {
    const response = await this.send(path, {}, 'application/vnd.github.raw+json');
    if (response.status === 404) {
      return '';
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`GitHub API error (${response.status}): ${text.slice(0, 240)}`);
    }

    return response.text();
  }

  async graphql<Result>(query: string, variables: Record<string, unknown>): Promise<Result> {
    const response = await this.http(githubGraphqlUrl(this.server), {
      method: 'POST',
      headers: { Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'mempengy-work' },
      body: JSON.stringify({ query, variables })
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`GitHub API error (${response.status}): ${text.slice(0, 240)}`);
    }

    const result = (await response.json()) as { data?: Result; errors?: { message: string }[] };
    if (result.errors?.length) {
      throw new Error(`GitHub GraphQL error: ${result.errors.map((error) => error.message).join('; ')}`);
    }

    return (result.data ?? {}) as Result;
  }

  private send(path: string, init: RequestInit, accept: string): Promise<Response> {
    return this.http(`${githubApiBase(this.server)}${path}`, {
      ...init,
      headers: {
        Accept: accept,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'mempengy-work',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {})
      }
    });
  }

  async reviewThreads(slug: string, number: number): Promise<CommentThread[]> {
    const { owner, repo } = partsOf(slug);
    const data = await this.graphql<{
      viewer?: { login?: string };
      repository?: { pullRequest?: { reviewThreads?: { nodes: GitHubGraphQLThreadNode[] } } };
    }>(REVIEW_THREADS, { owner, repo, number });
    const viewerLogin = data.viewer?.login?.toLowerCase();
    const nodes = data.repository?.pullRequest?.reviewThreads?.nodes ?? [];

    return nodes
      .filter((node) => node.comments.nodes.length > 0)
      .map<CommentThread>((node) => {
        const line = node.line ?? node.originalLine ?? 1;

        return {
          id: node.id,
          filePath: node.path,
          side: node.diffSide === 'LEFT' ? 'old' : 'new',
          lineStart: line,
          lineEnd: line,
          isResolved: node.isResolved,
          isRemote: true,
          comments: node.comments.nodes.map((comment) => {
            const login = comment.author?.login ?? 'ghost';

            return {
              id: String(comment.databaseId),
              author: login,
              role: comment.authorAssociation && comment.authorAssociation !== 'NONE' ? comment.authorAssociation : undefined,
              body: comment.body,
              createdAt: Date.parse(comment.createdAt) || Date.now(),
              isOwn: Boolean(viewerLogin && login.toLowerCase() === viewerLogin)
            };
          })
        };
      });
  }

  async associatedPulls(slug: string, sha: string): Promise<AssociatedPull[]> {
    const { owner, repo } = partsOf(slug);
    const data = await this.graphql<{ repository?: { object?: { associatedPullRequests?: { nodes: AssociatedPull[] } } | null } }>(ASSOCIATED_PULLS, {
      owner,
      repo,
      oid: sha
    });

    return data.repository?.object?.associatedPullRequests?.nodes ?? [];
  }

  fileAt(slug: string, filePath: string, ref: string): Promise<string> {
    const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');

    return this.raw(`/repos/${slug}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`);
  }
}

function summaryOf(pr: GitHubPrDto, fallbackSlug: string): ChangeRequestSummary {
  return {
    id: String(pr.id),
    number: pr.number,
    title: pr.title,
    author: pr.user?.login ?? 'unknown',
    baseRef: pr.base.ref,
    headRef: pr.head.ref,
    repoSlug: pr.base.repo?.full_name ?? fallbackSlug,
    url: pr.html_url,
    updatedAt: Date.parse(pr.updated_at) || Date.now(),
    isDraft: Boolean(pr.draft),
    commentCount: (pr.comments ?? 0) + (pr.review_comments ?? 0),
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changed_files
  };
}

async function findByCommit(
  api: GitHubApi,
  repo: RepoRef,
  headSha: string,
  options: { baseRef?: string; baseSha?: string; upstreamSha?: string }
): Promise<ChangeRequestMatch | null> {
  const found = (node: AssociatedPull, state: ChangeRequestMatch['state'], matchKind: ChangeRequestMatch['matchKind']): ChangeRequestMatch => ({
    ...repo,
    number: node.number,
    title: node.title,
    url: node.url,
    state,
    matchKind
  });
  const nodes = (await api.associatedPulls(repo.slug, headSha)).filter((node) => node.state === 'OPEN' || node.state === 'MERGED');
  const matchesBase = (node: AssociatedPull) =>
    Boolean((options.baseSha && node.baseRefOid === options.baseSha) || (options.baseRef && node.baseRefName === options.baseRef));
  const byBase = (first: AssociatedPull, second: AssociatedPull) => Number(matchesBase(second)) - Number(matchesBase(first));

  // 1. An open pull request whose head is this commit.
  const exactOpen = nodes.filter((node) => node.state === 'OPEN' && node.headRefOid === headSha).sort(byBase)[0];
  if (exactOpen) {
    return found(exactOpen, 'open', 'exact');
  }

  // 2. A merged one whose head, merge or squash commit is this commit.
  const exactMerged = nodes.filter((node) => node.state === 'MERGED' && (node.headRefOid === headSha || node.mergeCommit?.oid === headSha)).sort(byBase)[0];
  if (exactMerged) {
    return found(exactMerged, 'merged', exactMerged.headRefOid === headSha ? 'exact' : 'merged_commit');
  }

  // 3. The branch has commits not pushed yet, and its pushed head is an open pull request's.
  if (options.upstreamSha && options.upstreamSha !== headSha) {
    const upstream = (await api.associatedPulls(repo.slug, options.upstreamSha)).find(
      (node) => node.state === 'OPEN' && node.headRefOid === options.upstreamSha
    );
    if (upstream) {
      return found(upstream, 'open', 'branch_diverged');
    }
  }

  return null;
}

async function blameOf(api: GitHubApi, repo: RepoRef, ref: string, filePath: string, lines: { start: number; end: number }): Promise<string> {
  const from = Math.max(1, lines.start);
  const to = Math.max(from, Math.min(from + 40, lines.end));
  const { owner, repo: name } = partsOf(repo.slug);
  const [content, data] = await Promise.all([
    api.fileAt(repo.slug, filePath, ref).catch(() => ''),
    api.graphql<{
      repository?: {
        object?: {
          blame?: {
            ranges: {
              startingLine: number;
              endingLine: number;
              commit: { abbreviatedOid?: string; authoredDate?: string; author?: { name?: string } | null };
            }[];
          };
        };
      };
    }>(BLAME, { owner, repo: name, expr: ref, path: filePath })
  ]);
  const ranges = data.repository?.object?.blame?.ranges ?? [];
  const fileLines = content ? content.replace(/\r\n/g, '\n').split('\n') : [];
  const output: string[] = [];
  for (const range of ranges) {
    const start = Math.max(from, range.startingLine);
    const end = Math.min(to, range.endingLine);
    const sha = range.commit.abbreviatedOid ?? '0000000';
    const author = range.commit.author?.name ?? 'unknown';
    const date = (range.commit.authoredDate ?? '').slice(0, 10) || 'unknown';
    for (let lineNumber = start; lineNumber <= end; lineNumber++) {
      output.push(`${sha} (${author} ${date} ${String(lineNumber).padStart(4)}) ${fileLines[lineNumber - 1] ?? ''}`);
    }
  }

  return output.length > 0 ? output.join('\n') : '(no blame output)';
}

export const githubReview: GitReviewApi = {
  filters: [{ id: 'review_requested', isDefault: true }, { id: 'authored' }, { id: 'open' }],

  async listRepos(http, server) {
    const repos = await new GitHubApi(http, server).rest<{ full_name: string; default_branch?: string }[]>('/user/repos?sort=updated&per_page=50');

    return repos.map((repo) => ({ slug: repo.full_name, label: repo.full_name, defaultBranch: repo.default_branch }));
  },

  async listChangeRequests(http, server, query) {
    const api = new GitHubApi(http, server);
    if (query.repo && query.filter === 'open' && !query.search?.trim()) {
      const pulls = await api.rest<GitHubPrDto[]>(`/repos/${query.repo}/pulls?state=open&sort=updated&direction=desc&per_page=30`);

      return pulls.map((pr) => summaryOf(pr, query.repo!));
    }

    const qualifiers = ['is:pr', 'is:open'];
    if (query.repo) {
      qualifiers.push(`repo:${query.repo}`);
    }

    if (query.filter === 'review_requested') {
      qualifiers.push('review-requested:@me');
    } else if (query.filter === 'authored') {
      qualifiers.push('author:@me');
    }

    if (query.search?.trim()) {
      qualifiers.push(query.search.trim());
    }

    const found = await api.rest<{
      items: {
        id: number;
        number: number;
        title: string;
        html_url: string;
        draft?: boolean;
        updated_at: string;
        comments?: number;
        repository_url: string;
        user?: { login?: string };
      }[];
    }>(`/search/issues?q=${encodeURIComponent(qualifiers.join(' '))}&sort=updated&order=desc&per_page=30`);

    return found.items.map((item) => ({
      id: String(item.id),
      number: item.number,
      title: item.title,
      author: item.user?.login ?? 'unknown',
      baseRef: '',
      headRef: '',
      repoSlug: item.repository_url.replace(/^.*\/repos\//, ''),
      url: item.html_url,
      updatedAt: Date.parse(item.updated_at) || Date.now(),
      isDraft: Boolean(item.draft),
      commentCount: item.comments
    }));
  },

  async loadChangeRequest(http, server, request) {
    const api = new GitHubApi(http, server);
    const base = `/repos/${request.slug}/pulls/${request.number}`;
    const [pr, files, threads] = await Promise.all([
      api.rest<GitHubPrDto>(base),
      api.rest<GitHubFileDto[]>(`${base}/files?per_page=100`),
      api.reviewThreads(request.slug, request.number)
    ]);

    return {
      title: `PR #${pr.number} · ${pr.title}`,
      description: pr.body ?? '',
      url: pr.html_url,
      state: pr.merged || pr.merged_at ? 'merged' : 'open',
      baseRef: pr.base.ref,
      headRef: pr.head.ref,
      diffRefs: { baseSha: pr.base.sha, startSha: pr.base.sha, headSha: pr.head.sha },
      headFetchRef: `refs/pull/${pr.number}/head`,
      files: files.map((entry) =>
        parseSingleFilePatch({
          path: entry.filename,
          oldPath: entry.previous_filename,
          status: mapStatus(entry.status),
          patch: entry.patch,
          additions: entry.additions,
          deletions: entry.deletions,
          isBinary: !entry.patch && entry.additions === 0 && entry.deletions === 0
        })
      ),
      threads
    };
  },

  findChangeRequestByCommit: (http, server, repo, sha, context) => findByCommit(new GitHubApi(http, server), repo, sha, context),

  async createThread(http, server, input) {
    const api = new GitHubApi(http, server);
    const { request } = input;
    const created = await api.rest<{ id: number; body: string; created_at: string; user?: { login?: string } }>(
      `/repos/${request.slug}/pulls/${request.number}/comments`,
      {
        method: 'POST',
        body: JSON.stringify({
          body: input.body,
          commit_id: input.diffRefs.headSha,
          path: input.filePath,
          side: input.side === 'old' ? 'LEFT' : 'RIGHT',
          line: input.line
        })
      }
    );
    const threads = await api.reviewThreads(request.slug, request.number);
    const matched = threads.find((thread) => thread.comments.some((comment) => comment.id === String(created.id)));

    return (
      matched ?? {
        id: `gh-c-${created.id}`,
        filePath: input.filePath,
        side: input.side,
        lineStart: input.line,
        lineEnd: input.line,
        isResolved: false,
        isRemote: true,
        comments: [
          {
            id: String(created.id),
            author: created.user?.login ?? 'you',
            body: created.body,
            createdAt: Date.parse(created.created_at) || Date.now(),
            isOwn: true
          }
        ]
      }
    );
  },

  async reply(http, server, input) {
    const api = new GitHubApi(http, server);
    const { request } = input;
    await api.rest(`/repos/${request.slug}/pulls/${request.number}/comments/${input.rootCommentId}/replies`, {
      method: 'POST',
      body: JSON.stringify({ body: input.body })
    });
    const threads = await api.reviewThreads(request.slug, request.number);
    const matched = threads.find((thread) => thread.id === input.threadId || thread.comments.some((comment) => comment.id === input.rootCommentId));
    if (!matched) {
      throw new Error('Reply posted, but could not reload thread.');
    }

    return matched;
  },

  async setResolved(http, server, thread, isResolved) {
    const mutation = isResolved
      ? `mutation($threadId: ID!) { resolveReviewThread(input: { threadId: $threadId }) { thread { isResolved } } }`
      : `mutation($threadId: ID!) { unresolveReviewThread(input: { threadId: $threadId }) { thread { isResolved } } }`;
    const data = await new GitHubApi(http, server).graphql<{
      resolveReviewThread?: { thread?: { isResolved: boolean } };
      unresolveReviewThread?: { thread?: { isResolved: boolean } };
    }>(mutation, { threadId: thread.threadId });

    return data.resolveReviewThread?.thread?.isResolved ?? data.unresolveReviewThread?.thread?.isResolved ?? isResolved;
  },

  async deleteComment(http, server, comment) {
    await new GitHubApi(http, server).rest(`/repos/${comment.request.slug}/pulls/comments/${comment.commentId}`, { method: 'DELETE' });
  },

  readFile: (http, server, repo, path, ref) => new GitHubApi(http, server).fileAt(repo.slug, path, ref),

  blame: (http, server, repo, ref, path, lines) => blameOf(new GitHubApi(http, server), repo, ref, path, lines)
};
