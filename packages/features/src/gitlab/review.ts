// GitLab's review API for code review: merge requests, their discussions, files at a commit and blame. Every call is given a client that
// the core already signed in, for gitlab.com or a self-managed server.
import type { GitHttp, GitReviewApi, GitServer } from '@mempengy/feature-api/main';
import { parseSingleFilePatch } from '@mempengy/shared/git-hosting/diff-parser';
import type { ChangeRequestMatch, CommentThread, DiffFileStatus, RepoRef } from '@mempengy/shared/git-hosting/review';

interface GitLabProjectDto {
  path_with_namespace: string;
  default_branch?: string;
}

interface GitLabMrDto {
  id: number;
  iid: number;
  title: string;
  description: string | null;
  web_url: string;
  state?: string;
  sha?: string;
  merge_commit_sha?: string | null;
  squash_commit_sha?: string | null;
  draft?: boolean;
  work_in_progress?: boolean;
  updated_at: string;
  user_notes_count?: number;
  source_branch: string;
  target_branch: string;
  references?: { full?: string };
  author?: { username?: string };
  diff_refs?: { base_sha: string; start_sha: string; head_sha: string };
}

interface GitLabDiffDto {
  old_path: string;
  new_path: string;
  new_file: boolean;
  renamed_file: boolean;
  deleted_file: boolean;
  diff: string;
}

interface GitLabNoteDto {
  id: number;
  body: string;
  system: boolean;
  created_at: string;
  resolvable?: boolean;
  resolved?: boolean;
  author?: { username?: string };
  position?: { new_path?: string; old_path?: string; new_line?: number | null; old_line?: number | null };
}

interface GitLabDiscussionDto {
  id: string;
  individual_note: boolean;
  notes: GitLabNoteDto[];
}

interface BlameRangeDto {
  commit?: { short_id?: string; id?: string; author_name?: string; authored_date?: string; committed_date?: string };
  lines?: string[];
}

function mapStatus(diff: GitLabDiffDto): DiffFileStatus {
  if (diff.new_file) {
    return 'added';
  }

  if (diff.deleted_file) {
    return 'deleted';
  }

  if (diff.renamed_file) {
    return 'renamed';
  }

  return 'modified';
}

function isInsufficientScope(text: string): boolean {
  try {
    return (JSON.parse(text) as { error?: unknown }).error === 'insufficient_scope';
  } catch {
    return false;
  }
}

function toThread(discussion: GitLabDiscussionDto, viewer: string | undefined): CommentThread {
  const userNotes = discussion.notes.filter((note) => !note.system);
  const position = userNotes[0]?.position;
  const isOld = position?.old_line != null && position?.new_line == null;
  const line = isOld ? (position?.old_line ?? 1) : (position?.new_line ?? position?.old_line ?? 1);

  return {
    id: discussion.id,
    filePath: position?.new_path ?? position?.old_path ?? '',
    side: isOld ? 'old' : 'new',
    lineStart: line,
    lineEnd: line,
    isResolved: userNotes.some((note) => note.resolvable) && userNotes.every((note) => !note.resolvable || note.resolved),
    isRemote: true,
    comments: userNotes.map((note) => {
      const username = note.author?.username ?? 'unknown';

      return {
        id: String(note.id),
        author: username,
        body: note.body,
        createdAt: Date.parse(note.created_at) || Date.now(),
        isOwn: Boolean(viewer && username.toLowerCase() === viewer)
      };
    })
  };
}

/** GitLab's v4 API for one server, over a signed-in client. */
class GitLabApi {
  constructor(
    private readonly http: GitHttp,
    private readonly server: GitServer
  ) {}

  async rest<Result = unknown>(path: string, init: RequestInit = {}): Promise<Result> {
    const response = await this.send(path, init);
    if (response.status === 403) {
      const text = await response.text().catch(() => '');
      if (isInsufficientScope(text)) {
        throw new Error(`${this.server.label} needs a token with the api or read_api scope. Sign in again with one.`);
      }

      throw new Error(`GitLab API error (403): ${text.slice(0, 240)}`);
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`GitLab API error (${response.status}): ${text.slice(0, 240)}`);
    }

    if (response.status === 204) {
      return undefined as Result;
    }

    return (await response.json()) as Result;
  }

  /** A file's raw text, or an empty string when there is none at that ref. */
  async raw(path: string): Promise<string> {
    const response = await this.send(path, {});
    if (response.status === 404) {
      return '';
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`GitLab API error (${response.status}): ${text.slice(0, 240)}`);
    }

    return response.text();
  }

  private send(path: string, init: RequestInit): Promise<Response> {
    return this.http(`${this.server.baseUrl}/api/v4${path}`, {
      ...init,
      headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) }
    });
  }

  /** Who is signed in, lower case, for telling their own comments apart. */
  async viewer(): Promise<string | undefined> {
    const user = await this.rest<{ username?: string }>('/user').catch(() => undefined);

    return user?.username?.toLowerCase();
  }

  async discussions(slug: string, iid: number): Promise<CommentThread[]> {
    const [discussions, viewer] = await Promise.all([
      this.rest<GitLabDiscussionDto[]>(`/projects/${encodeURIComponent(slug)}/merge_requests/${iid}/discussions?per_page=100`),
      this.viewer()
    ]);

    return discussions.filter((discussion) => discussion.notes.some((note) => !note.system && note.position)).map((discussion) => toThread(discussion, viewer));
  }

  async requestsForCommit(slug: string, sha: string): Promise<GitLabMrDto[]> {
    try {
      return await this.rest<GitLabMrDto[]>(`/projects/${encodeURIComponent(slug)}/repository/commits/${encodeURIComponent(sha)}/merge_requests`);
    } catch {
      return [];
    }
  }

  fileAt(slug: string, filePath: string, ref: string): Promise<string> {
    return this.raw(`/projects/${encodeURIComponent(slug)}/repository/files/${encodeURIComponent(filePath)}/raw?ref=${encodeURIComponent(ref)}`);
  }
}

async function findByCommit(api: GitLabApi, repo: RepoRef, headSha: string, options: { baseRef?: string; upstreamSha?: string }): Promise<ChangeRequestMatch | null> {
  const found = (request: GitLabMrDto, state: ChangeRequestMatch['state'], matchKind: ChangeRequestMatch['matchKind']): ChangeRequestMatch => ({
    ...repo,
    number: request.iid,
    title: request.title,
    url: request.web_url,
    state,
    matchKind
  });
  const requests = (await api.requestsForCommit(repo.slug, headSha)).filter((request) => request.state === 'opened' || request.state === 'merged');
  const matchesBase = (request: GitLabMrDto) => Boolean(options.baseRef && request.target_branch === options.baseRef);
  const byBase = (first: GitLabMrDto, second: GitLabMrDto) => Number(matchesBase(second)) - Number(matchesBase(first));

  // 1. An open merge request whose head is this commit.
  const exactOpen = requests.filter((request) => request.state === 'opened' && request.sha === headSha).sort(byBase)[0];
  if (exactOpen) {
    return found(exactOpen, 'open', 'exact');
  }

  // 2. A merged one whose head, merge or squash commit is this commit.
  const exactMerged = requests
    .filter((request) => request.state === 'merged' && [request.sha, request.merge_commit_sha, request.squash_commit_sha].includes(headSha))
    .sort(byBase)[0];
  if (exactMerged) {
    return found(exactMerged, 'merged', exactMerged.sha === headSha ? 'exact' : 'merged_commit');
  }

  // 3. The branch has commits not pushed yet, and its pushed head is an open merge request's.
  if (options.upstreamSha && options.upstreamSha !== headSha) {
    const upstream = (await api.requestsForCommit(repo.slug, options.upstreamSha)).find(
      (request) => request.state === 'opened' && request.sha === options.upstreamSha
    );
    if (upstream) {
      return found(upstream, 'open', 'branch_diverged');
    }
  }

  return null;
}

async function blameOf(api: GitLabApi, repo: RepoRef, ref: string, filePath: string, lines: { start: number; end: number }): Promise<string> {
  const from = Math.max(1, lines.start);
  const to = Math.max(from, Math.min(from + 40, lines.end));
  const ranges = await api.rest<BlameRangeDto[]>(
    `/projects/${encodeURIComponent(repo.slug)}/repository/files/${encodeURIComponent(filePath)}/blame?ref=${encodeURIComponent(ref)}&range%5Bstart%5D=${from}&range%5Bend%5D=${to}`
  );
  const output: string[] = [];
  let lineNumber = from;
  for (const range of Array.isArray(ranges) ? ranges : []) {
    const sha = range.commit?.short_id ?? range.commit?.id?.slice(0, 8) ?? '0000000';
    const author = range.commit?.author_name ?? 'unknown';
    const date = (range.commit?.authored_date ?? range.commit?.committed_date ?? '').slice(0, 10) || 'unknown';
    for (const line of range.lines ?? []) {
      output.push(`${sha} (${author} ${date} ${String(lineNumber).padStart(4)}) ${line}`);
      lineNumber++;
    }
  }

  return output.length > 0 ? output.join('\n') : '(no blame output)';
}

export const gitlabReview: GitReviewApi = {
  filters: [{ id: 'assigned', isDefault: true }, { id: 'authored' }, { id: 'open' }],

  async listRepos(http, server) {
    const projects = await new GitLabApi(http, server).rest<GitLabProjectDto[]>('/projects?membership=true&order_by=last_activity_at&per_page=50');

    return projects.map((project) => ({ slug: project.path_with_namespace, label: project.path_with_namespace, defaultBranch: project.default_branch }));
  },

  async listChangeRequests(http, server, query) {
    const params = new URLSearchParams({ state: 'opened', order_by: 'updated_at', sort: 'desc', per_page: '30' });
    const scopes: Record<string, string> = { assigned: 'assigned_to_me', authored: 'created_by_me' };
    params.set('scope', scopes[query.filter] ?? 'all');
    if (query.search?.trim()) {
      params.set('search', query.search.trim());
    }

    const endpoint = query.repo ? `/projects/${encodeURIComponent(query.repo)}/merge_requests?${params}` : `/merge_requests?${params}`;
    const requests = await new GitLabApi(http, server).rest<GitLabMrDto[]>(endpoint);

    return requests.map((request) => ({
      id: String(request.id),
      number: request.iid,
      title: request.title,
      author: request.author?.username ?? 'unknown',
      baseRef: request.target_branch,
      headRef: request.source_branch,
      repoSlug: query.repo || request.references?.full?.replace(/!\d+$/, '') || '',
      url: request.web_url,
      updatedAt: Date.parse(request.updated_at) || Date.now(),
      isDraft: Boolean(request.draft || request.work_in_progress),
      commentCount: request.user_notes_count
    }));
  },

  async loadChangeRequest(http, server, request) {
    const api = new GitLabApi(http, server);
    const base = `/projects/${encodeURIComponent(request.slug)}/merge_requests/${request.number}`;
    const [mr, diffs, threads] = await Promise.all([
      api.rest<GitLabMrDto>(base),
      api.rest<GitLabDiffDto[]>(`${base}/diffs?per_page=100`),
      api.discussions(request.slug, request.number)
    ]);
    const refs = mr.diff_refs;

    return {
      title: `MR !${mr.iid} · ${mr.title}`,
      description: mr.description ?? '',
      url: mr.web_url,
      state: mr.state === 'merged' ? 'merged' : 'open',
      baseRef: mr.target_branch,
      headRef: mr.source_branch,
      diffRefs: refs ? { baseSha: refs.base_sha, startSha: refs.start_sha, headSha: refs.head_sha } : { baseSha: '', startSha: '', headSha: mr.sha ?? '' },
      headFetchRef: `refs/merge-requests/${mr.iid}/head`,
      files: diffs.map((entry) =>
        parseSingleFilePatch({
          path: entry.new_path,
          oldPath: entry.old_path,
          status: mapStatus(entry),
          patch: entry.diff,
          isBinary: entry.diff.includes('Binary files ')
        })
      ),
      threads
    };
  },

  findChangeRequestByCommit: (http, server, repo, sha, context) => findByCommit(new GitLabApi(http, server), repo, sha, context),

  async createThread(http, server, input) {
    const api = new GitLabApi(http, server);
    const { request, diffRefs } = input;
    const position = {
      position_type: 'text',
      base_sha: diffRefs.baseSha,
      start_sha: diffRefs.startSha,
      head_sha: diffRefs.headSha,
      old_path: input.filePath,
      new_path: input.filePath,
      ...(input.side === 'old' ? { old_line: input.line } : { new_line: input.line })
    };
    const [discussion, viewer] = await Promise.all([
      api.rest<GitLabDiscussionDto>(`/projects/${encodeURIComponent(request.slug)}/merge_requests/${request.number}/discussions`, {
        method: 'POST',
        body: JSON.stringify({ body: input.body, position })
      }),
      api.viewer()
    ]);

    return toThread(discussion, viewer);
  },

  async reply(http, server, input) {
    const api = new GitLabApi(http, server);
    const { request } = input;
    await api.rest(`/projects/${encodeURIComponent(request.slug)}/merge_requests/${request.number}/discussions/${input.threadId}/notes`, {
      method: 'POST',
      body: JSON.stringify({ body: input.body })
    });
    const matched = (await api.discussions(request.slug, request.number)).find((thread) => thread.id === input.threadId);
    if (!matched) {
      throw new Error('Reply posted, but could not reload discussion.');
    }

    return matched;
  },

  async setResolved(http, server, thread, isResolved) {
    const { request } = thread;
    await new GitLabApi(http, server).rest(`/projects/${encodeURIComponent(request.slug)}/merge_requests/${request.number}/discussions/${thread.threadId}`, {
      method: 'PUT',
      body: JSON.stringify({ resolved: isResolved })
    });

    return isResolved;
  },

  async deleteComment(http, server, comment) {
    const { request } = comment;
    await new GitLabApi(http, server).rest(
      `/projects/${encodeURIComponent(request.slug)}/merge_requests/${request.number}/discussions/${comment.threadId}/notes/${comment.commentId}`,
      { method: 'DELETE' }
    );
  },

  readFile: (http, server, repo, path, ref) => new GitLabApi(http, server).fileAt(repo.slug, path, ref),

  blame: (http, server, repo, ref, path, lines) => blameOf(new GitLabApi(http, server), repo, ref, path, lines)
};
