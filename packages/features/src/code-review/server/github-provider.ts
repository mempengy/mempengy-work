import { parseSingleFilePatch } from '@mempengy/shared/features/code-review/common/diff-parser';
import type {
  CommentThread,
  DiffFile,
  DiffFileStatus,
  DiffSide,
  MatchedRemotePull,
  RemotePullItem,
  RemotePullState,
  RemoteRepoItem
} from '@mempengy/shared/features/code-review/common/types';
import type { ReviewAuthManager } from './auth';

const GITHUB_API = 'https://api.github.com';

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

export class GitHubProvider {
  constructor(
    private auth: ReviewAuthManager,
    private fetchFn: typeof fetch = fetch
  ) {}

  async listRepos(): Promise<RemoteRepoItem[]> {
    const json = await this.rest<{ full_name: string; default_branch?: string }[]>('/user/repos?sort=updated&per_page=50');

    return json.map((repo) => ({
      slug: repo.full_name,
      label: repo.full_name,
      defaultBranch: repo.default_branch
    }));
  }

  async listPullRequests(query: { repo?: string; filter: 'review_requested' | 'authored' | 'open'; search?: string }): Promise<RemotePullItem[]> {
    if (query.repo && query.filter === 'open' && !query.search?.trim()) {
      const pulls = await this.rest<GitHubPrDto[]>(`/repos/${query.repo}/pulls?state=open&sort=updated&direction=desc&per_page=30`);

      return pulls.map((pr) => this.toPullItem(pr, query.repo!));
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

    const searchRes = await this.rest<{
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

    return searchRes.items.map((item) => {
      const slug = item.repository_url.replace(`${GITHUB_API}/repos/`, '');

      return {
        id: String(item.id),
        number: item.number,
        title: item.title,
        author: item.user?.login ?? 'unknown',
        baseRef: '',
        headRef: '',
        repoSlug: slug,
        url: item.html_url,
        updatedAt: Date.parse(item.updated_at) || Date.now(),
        isDraft: Boolean(item.draft),
        commentCount: item.comments
      };
    });
  }

  async loadPullRequest(
    owner: string,
    repo: string,
    number: number
  ): Promise<{
    title: string;
    description: string;
    url: string;
    remoteState: RemotePullState;
    baseRef: string;
    headRef: string;
    diffRefs: { baseSha: string; startSha: string; headSha: string };
    files: DiffFile[];
    threads: CommentThread[];
  }> {
    const [pr, filesDto, threads] = await Promise.all([
      this.rest<GitHubPrDto>(`/repos/${owner}/${repo}/pulls/${number}`),
      this.rest<GitHubFileDto[]>(`/repos/${owner}/${repo}/pulls/${number}/files?per_page=100`),
      this.fetchReviewThreads(owner, repo, number)
    ]);

    const files = filesDto.map((entry) =>
      parseSingleFilePatch({
        path: entry.filename,
        oldPath: entry.previous_filename,
        status: mapStatus(entry.status),
        patch: entry.patch,
        additions: entry.additions,
        deletions: entry.deletions,
        isBinary: !entry.patch && entry.additions === 0 && entry.deletions === 0
      })
    );

    return {
      title: `PR #${pr.number} · ${pr.title}`,
      description: pr.body ?? '',
      url: pr.html_url,
      remoteState: pr.merged || pr.merged_at ? 'merged' : 'open',
      baseRef: pr.base.ref,
      headRef: pr.head.ref,
      diffRefs: { baseSha: pr.base.sha, startSha: pr.base.sha, headSha: pr.head.sha },
      files,
      threads
    };
  }

  /** Finds an active (open) or merged PR matching a commit SHA (including merge/squash commits). */
  async findPullRequestByCommit(
    owner: string,
    repo: string,
    headSha: string,
    options: { baseRef?: string; baseSha?: string; upstreamSha?: string } = {}
  ): Promise<MatchedRemotePull | null> {
    const slug = `${owner}/${repo}`;
    const nodes = await this.fetchAssociatedPulls(owner, repo, headSha);
    const activeOrMerged = nodes.filter((node) => node.state === 'OPEN' || node.state === 'MERGED');

    const matchesBase = (node: { baseRefName: string; baseRefOid: string }) =>
      Boolean((options.baseSha && node.baseRefOid === options.baseSha) || (options.baseRef && node.baseRefName === options.baseRef));

    // 1. Exact open PR head match
    const exactOpen = activeOrMerged
      .filter((node) => node.state === 'OPEN' && node.headRefOid === headSha)
      .sort((a, b) => Number(matchesBase(b)) - Number(matchesBase(a)))[0];
    if (exactOpen) {
      return {
        source: 'github',
        repoSlug: slug,
        number: exactOpen.number,
        title: exactOpen.title,
        url: exactOpen.url,
        state: 'open',
        matchKind: 'exact'
      };
    }

    // 2. Exact merged PR match (head SHA or merge/squash commit SHA)
    const exactMerged = activeOrMerged
      .filter((node) => node.state === 'MERGED' && (node.headRefOid === headSha || node.mergeCommit?.oid === headSha))
      .sort((a, b) => Number(matchesBase(b)) - Number(matchesBase(a)))[0];
    if (exactMerged) {
      return {
        source: 'github',
        repoSlug: slug,
        number: exactMerged.number,
        title: exactMerged.title,
        url: exactMerged.url,
        state: 'merged',
        matchKind: exactMerged.headRefOid === headSha ? 'exact' : 'merged_commit'
      };
    }

    // 3. Local branch has unpushed commits, but upstream commit matches an open PR
    if (options.upstreamSha && options.upstreamSha !== headSha) {
      const upstreamNodes = await this.fetchAssociatedPulls(owner, repo, options.upstreamSha);
      const upstreamOpen = upstreamNodes.find((node) => node.state === 'OPEN' && node.headRefOid === options.upstreamSha);
      if (upstreamOpen) {
        return {
          source: 'github',
          repoSlug: slug,
          number: upstreamOpen.number,
          title: upstreamOpen.title,
          url: upstreamOpen.url,
          state: 'open',
          matchKind: 'branch_diverged'
        };
      }
    }

    return null;
  }

  private async fetchAssociatedPulls(owner: string, repo: string, sha: string) {
    const query = `
      query($owner: String!, $repo: String!, $oid: GitObjectID!) {
        repository(owner: $owner, name: $repo) {
          object(oid: $oid) {
            ... on Commit {
              associatedPullRequests(first: 10) {
                nodes {
                  number
                  state
                  title
                  url
                  headRefOid
                  baseRefOid
                  headRefName
                  baseRefName
                  mergeCommit { oid }
                }
              }
            }
          }
        }
      }
    `;

    const data = await this.graphql<{
      repository?: {
        object?: {
          associatedPullRequests?: {
            nodes: {
              number: number;
              state: string;
              title: string;
              url: string;
              headRefOid: string;
              baseRefOid: string;
              headRefName: string;
              baseRefName: string;
              mergeCommit?: { oid: string } | null;
            }[];
          };
        } | null;
      };
    }>(query, { owner, repo, oid: sha });

    return data.repository?.object?.associatedPullRequests?.nodes ?? [];
  }

  async createReviewComment(input: {
    owner: string;
    repo: string;
    number: number;
    commitId: string;
    filePath: string;
    side: DiffSide;
    line: number;
    body: string;
  }): Promise<CommentThread> {
    const created = await this.rest<{ id: number; body: string; created_at: string; user?: { login?: string } }>(
      `/repos/${input.owner}/${input.repo}/pulls/${input.number}/comments`,
      {
        method: 'POST',
        body: JSON.stringify({
          body: input.body,
          commit_id: input.commitId,
          path: input.filePath,
          side: input.side === 'old' ? 'LEFT' : 'RIGHT',
          line: input.line
        })
      }
    );

    const threads = await this.fetchReviewThreads(input.owner, input.repo, input.number);
    const matched = threads.find((thread) => thread.comments.some((comment) => comment.id === String(created.id)));
    if (matched) {
      return matched;
    }

    return {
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
    };
  }

  async replyToComment(input: { owner: string; repo: string; number: number; rootCommentId: string; threadId: string; body: string }): Promise<CommentThread> {
    await this.rest(`/repos/${input.owner}/${input.repo}/pulls/${input.number}/comments/${input.rootCommentId}/replies`, {
      method: 'POST',
      body: JSON.stringify({ body: input.body })
    });

    const threads = await this.fetchReviewThreads(input.owner, input.repo, input.number);
    const matched = threads.find((thread) => thread.id === input.threadId || thread.comments.some((comment) => comment.id === input.rootCommentId));
    if (!matched) {
      throw new Error('Reply posted, but could not reload thread.');
    }

    return matched;
  }

  async setThreadResolved(threadNodeId: string, isResolved: boolean): Promise<boolean> {
    const mutation = isResolved
      ? `mutation($threadId: ID!) { resolveReviewThread(input: { threadId: $threadId }) { thread { isResolved } } }`
      : `mutation($threadId: ID!) { unresolveReviewThread(input: { threadId: $threadId }) { thread { isResolved } } }`;

    const data = await this.graphql<{
      resolveReviewThread?: { thread?: { isResolved: boolean } };
      unresolveReviewThread?: { thread?: { isResolved: boolean } };
    }>(mutation, { threadId: threadNodeId });

    return data.resolveReviewThread?.thread?.isResolved ?? data.unresolveReviewThread?.thread?.isResolved ?? isResolved;
  }

  async deleteComment(owner: string, repo: string, commentId: string): Promise<void> {
    await this.rest(`/repos/${owner}/${repo}/pulls/comments/${commentId}`, { method: 'DELETE' });
  }

  async fetchFileAtRef(owner: string, repo: string, filePath: string, ref: string): Promise<string> {
    const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');

    return this.restRaw(`/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`, 'application/vnd.github.raw+json');
  }

  async blameFile(owner: string, repo: string, ref: string, filePath: string, startLine: number, endLine: number): Promise<string> {
    const from = Math.max(1, startLine);
    const to = Math.max(from, Math.min(from + 40, endLine));
    const query = `
      query($owner: String!, $repo: String!, $expr: String!, $path: String!) {
        repository(owner: $owner, name: $repo) {
          object(expression: $expr) {
            ... on Commit {
              blame(path: $path) {
                ranges {
                  startingLine
                  endingLine
                  commit {
                    abbreviatedOid
                    authoredDate
                    author { name }
                  }
                }
              }
            }
          }
        }
      }
    `;

    const [content, data] = await Promise.all([
      this.fetchFileAtRef(owner, repo, filePath, ref).catch(() => ''),
      this.graphql<{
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
      }>(query, { owner, repo, expr: ref, path: filePath })
    ]);

    const ranges = data.repository?.object?.blame?.ranges ?? [];
    if (ranges.length === 0) {
      return '(no blame output)';
    }

    const lines = content ? content.replace(/\r\n/g, '\n').split('\n') : [];
    const output: string[] = [];

    for (const range of ranges) {
      const start = Math.max(from, range.startingLine);
      const end = Math.min(to, range.endingLine);
      if (start > end) {
        continue;
      }

      const sha = range.commit.abbreviatedOid ?? '0000000';
      const author = range.commit.author?.name ?? 'unknown';
      const date = (range.commit.authoredDate ?? '').slice(0, 10) || 'unknown';
      for (let lineNo = start; lineNo <= end; lineNo++) {
        const text = lines[lineNo - 1] ?? '';
        output.push(`${sha} (${author} ${date} ${String(lineNo).padStart(4)}) ${text}`);
      }
    }

    return output.length > 0 ? output.join('\n') : '(no blame output)';
  }

  private async fetchReviewThreads(owner: string, repo: string, number: number): Promise<CommentThread[]> {
    const query = `
      query($owner: String!, $repo: String!, $number: Int!) {
        viewer { login }
        repository(owner: $owner, name: $repo) {
          pullRequest(number: $number) {
            reviewThreads(first: 100) {
              nodes {
                id
                isResolved
                path
                line
                originalLine
                diffSide
                comments(first: 50) {
                  nodes {
                    id
                    databaseId
                    body
                    createdAt
                    authorAssociation
                    author { login }
                  }
                }
              }
            }
          }
        }
      }
    `;

    const data = await this.graphql<{
      viewer?: { login?: string };
      repository?: { pullRequest?: { reviewThreads?: { nodes: GitHubGraphQLThreadNode[] } } };
    }>(query, { owner, repo, number });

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

  private toPullItem(pr: GitHubPrDto, fallbackSlug: string): RemotePullItem {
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

  private async rest<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.auth.requireGitHubToken();
    const response = await this.fetchFn(`${GITHUB_API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'mempengy-work',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {})
      }
    });

    if (response.status === 401) {
      this.auth.markNeedsReauth('github');
      throw new Error('GitHub session expired. Please sign in again.');
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`GitHub API error (${response.status}): ${text.slice(0, 240)}`);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return (await response.json()) as T;
  }

  private async restRaw(path: string, accept: string): Promise<string> {
    const token = await this.auth.requireGitHubToken();
    const response = await this.fetchFn(`${GITHUB_API}${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: accept,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'mempengy-work'
      }
    });

    if (response.status === 401) {
      this.auth.markNeedsReauth('github');
      throw new Error('GitHub session expired. Please sign in again.');
    }

    if (response.status === 404) {
      return '';
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`GitHub API error (${response.status}): ${text.slice(0, 240)}`);
    }

    return response.text();
  }

  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const result = await this.rest<{ data?: T; errors?: { message: string }[] }>('/graphql', {
      method: 'POST',
      body: JSON.stringify({ query, variables })
    });

    if (result.errors?.length) {
      throw new Error(`GitHub GraphQL error: ${result.errors.map((error) => error.message).join('; ')}`);
    }

    return (result.data ?? {}) as T;
  }
}
