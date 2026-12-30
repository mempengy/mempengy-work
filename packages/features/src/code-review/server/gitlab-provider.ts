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
  position?: {
    new_path?: string;
    old_path?: string;
    new_line?: number | null;
    old_line?: number | null;
  };
}

interface GitLabDiscussionDto {
  id: string;
  individual_note: boolean;
  notes: GitLabNoteDto[];
}

function mapGitLabStatus(diff: GitLabDiffDto): DiffFileStatus {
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

function isInsufficientScopeError(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as { error?: unknown };

    return parsed.error === 'insufficient_scope';
  } catch {
    return false;
  }
}

export class GitLabProvider {
  constructor(
    private auth: ReviewAuthManager,
    private fetchFn: typeof fetch = fetch
  ) {}

  async listProjects(serverId: string): Promise<RemoteRepoItem[]> {
    const projects = await this.rest<GitLabProjectDto[]>(serverId, '/projects?membership=true&order_by=last_activity_at&per_page=50');

    return projects.map((project) => ({
      slug: project.path_with_namespace,
      label: project.path_with_namespace,
      defaultBranch: project.default_branch
    }));
  }

  async listMergeRequests(query: { serverId: string; project?: string; filter: 'assigned' | 'authored' | 'open'; search?: string }): Promise<RemotePullItem[]> {
    const params = new URLSearchParams({ state: 'opened', order_by: 'updated_at', sort: 'desc', per_page: '30' });
    if (query.filter === 'assigned') {
      params.set('scope', 'assigned_to_me');
    } else if (query.filter === 'authored') {
      params.set('scope', 'created_by_me');
    } else {
      params.set('scope', 'all');
    }

    if (query.search?.trim()) {
      params.set('search', query.search.trim());
    }

    const endpoint = query.project
      ? `/projects/${encodeURIComponent(query.project)}/merge_requests?${params.toString()}`
      : `/merge_requests?${params.toString()}`;

    const items = await this.rest<GitLabMrDto[]>(query.serverId, endpoint);

    return items.map((mr) => {
      const slug = query.project || mr.references?.full?.replace(/!\d+$/, '') || '';

      return {
        id: String(mr.id),
        number: mr.iid,
        title: mr.title,
        author: mr.author?.username ?? 'unknown',
        baseRef: mr.target_branch,
        headRef: mr.source_branch,
        repoSlug: slug,
        url: mr.web_url,
        updatedAt: Date.parse(mr.updated_at) || Date.now(),
        isDraft: Boolean(mr.draft || mr.work_in_progress),
        commentCount: mr.user_notes_count
      };
    });
  }

  async loadMergeRequest(
    serverId: string,
    projectPath: string,
    iid: number
  ): Promise<{
    title: string;
    description: string;
    url: string;
    remoteState: RemotePullState;
    baseRef: string;
    headRef: string;
    diffRefs?: { baseSha: string; startSha: string; headSha: string };
    files: DiffFile[];
    threads: CommentThread[];
  }> {
    const encoded = encodeURIComponent(projectPath);
    const [mr, diffs, discussions] = await Promise.all([
      this.rest<GitLabMrDto>(serverId, `/projects/${encoded}/merge_requests/${iid}`),
      this.rest<GitLabDiffDto[]>(serverId, `/projects/${encoded}/merge_requests/${iid}/diffs?per_page=100`),
      this.fetchDiscussions(serverId, projectPath, iid)
    ]);

    const files = diffs.map((entry) =>
      parseSingleFilePatch({
        path: entry.new_path,
        oldPath: entry.old_path,
        status: mapGitLabStatus(entry),
        patch: entry.diff,
        isBinary: entry.diff.includes('Binary files ')
      })
    );

    return {
      title: `MR !${mr.iid} · ${mr.title}`,
      description: mr.description ?? '',
      url: mr.web_url,
      remoteState: mr.state === 'merged' ? 'merged' : 'open',
      baseRef: mr.target_branch,
      headRef: mr.source_branch,
      diffRefs: mr.diff_refs ? { baseSha: mr.diff_refs.base_sha, startSha: mr.diff_refs.start_sha, headSha: mr.diff_refs.head_sha } : undefined,
      files,
      threads: discussions
    };
  }

  /** Finds an active (opened) or merged MR matching a commit SHA (including merge/squash commits). */
  async findMergeRequestByCommit(
    serverId: string,
    projectPath: string,
    headSha: string,
    options: { baseRef?: string; upstreamSha?: string } = {}
  ): Promise<MatchedRemotePull | null> {
    const fetchForSha = async (sha: string): Promise<GitLabMrDto[]> => {
      try {
        const encoded = encodeURIComponent(projectPath);

        return await this.rest<GitLabMrDto[]>(serverId, `/projects/${encoded}/repository/commits/${encodeURIComponent(sha)}/merge_requests`);
      } catch {
        return [];
      }
    };

    const mrs = (await fetchForSha(headSha)).filter((mr) => mr.state === 'opened' || mr.state === 'merged');
    const matchesBase = (mr: GitLabMrDto) => Boolean(options.baseRef && mr.target_branch === options.baseRef);

    // 1. Exact open MR head match
    const exactOpen = mrs.filter((mr) => mr.state === 'opened' && mr.sha === headSha).sort((a, b) => Number(matchesBase(b)) - Number(matchesBase(a)))[0];
    if (exactOpen) {
      return {
        source: 'gitlab',
        serverId,
        repoSlug: projectPath,
        number: exactOpen.iid,
        title: exactOpen.title,
        url: exactOpen.web_url,
        state: 'open',
        matchKind: 'exact'
      };
    }

    // 2. Exact merged MR match (head SHA, merge commit SHA, or squash commit SHA)
    const exactMerged = mrs
      .filter((mr) => mr.state === 'merged' && (mr.sha === headSha || mr.merge_commit_sha === headSha || mr.squash_commit_sha === headSha))
      .sort((a, b) => Number(matchesBase(b)) - Number(matchesBase(a)))[0];
    if (exactMerged) {
      return {
        source: 'gitlab',
        serverId,
        repoSlug: projectPath,
        number: exactMerged.iid,
        title: exactMerged.title,
        url: exactMerged.web_url,
        state: 'merged',
        matchKind: exactMerged.sha === headSha ? 'exact' : 'merged_commit'
      };
    }

    // 3. Local branch has unpushed commits, but upstream commit matches an open MR
    if (options.upstreamSha && options.upstreamSha !== headSha) {
      const upstreamMrs = await fetchForSha(options.upstreamSha);
      const upstreamOpen = upstreamMrs.find((mr) => mr.state === 'opened' && mr.sha === options.upstreamSha);
      if (upstreamOpen) {
        return {
          source: 'gitlab',
          serverId,
          repoSlug: projectPath,
          number: upstreamOpen.iid,
          title: upstreamOpen.title,
          url: upstreamOpen.web_url,
          state: 'open',
          matchKind: 'branch_diverged'
        };
      }
    }

    return null;
  }

  async createDiscussion(input: {
    serverId: string;
    projectPath: string;
    iid: number;
    diffRefs: { baseSha: string; startSha: string; headSha: string };
    filePath: string;
    side: DiffSide;
    line: number;
    body: string;
  }): Promise<CommentThread> {
    const encoded = encodeURIComponent(input.projectPath);
    const position: Record<string, unknown> = {
      position_type: 'text',
      base_sha: input.diffRefs.baseSha,
      start_sha: input.diffRefs.startSha,
      head_sha: input.diffRefs.headSha,
      old_path: input.filePath,
      new_path: input.filePath,
      ...(input.side === 'old' ? { old_line: input.line } : { new_line: input.line })
    };

    const discussion = await this.rest<GitLabDiscussionDto>(input.serverId, `/projects/${encoded}/merge_requests/${input.iid}/discussions`, {
      method: 'POST',
      body: JSON.stringify({ body: input.body, position })
    });

    const credential = await this.auth.getGitLabCredential(input.serverId);

    return this.toThread(discussion, credential?.account || undefined);
  }

  async replyToDiscussion(input: { serverId: string; projectPath: string; iid: number; discussionId: string; body: string }): Promise<CommentThread> {
    const encoded = encodeURIComponent(input.projectPath);
    await this.rest(input.serverId, `/projects/${encoded}/merge_requests/${input.iid}/discussions/${input.discussionId}/notes`, {
      method: 'POST',
      body: JSON.stringify({ body: input.body })
    });

    const threads = await this.fetchDiscussions(input.serverId, input.projectPath, input.iid);
    const matched = threads.find((thread) => thread.id === input.discussionId);
    if (!matched) {
      throw new Error('Reply posted, but could not reload discussion.');
    }

    return matched;
  }

  async setDiscussionResolved(input: { serverId: string; projectPath: string; iid: number; discussionId: string; isResolved: boolean }): Promise<boolean> {
    const encoded = encodeURIComponent(input.projectPath);
    await this.rest(input.serverId, `/projects/${encoded}/merge_requests/${input.iid}/discussions/${input.discussionId}`, {
      method: 'PUT',
      body: JSON.stringify({ resolved: input.isResolved })
    });

    return input.isResolved;
  }

  async deleteNote(input: { serverId: string; projectPath: string; iid: number; discussionId: string; noteId: string }): Promise<void> {
    const encoded = encodeURIComponent(input.projectPath);
    await this.rest(input.serverId, `/projects/${encoded}/merge_requests/${input.iid}/discussions/${input.discussionId}/notes/${input.noteId}`, {
      method: 'DELETE'
    });
  }

  async fetchFileAtRef(serverId: string, projectPath: string, filePath: string, ref: string): Promise<string> {
    const encodedProject = encodeURIComponent(projectPath);
    const encodedFile = encodeURIComponent(filePath);

    return this.restRaw(serverId, `/projects/${encodedProject}/repository/files/${encodedFile}/raw?ref=${encodeURIComponent(ref)}`);
  }

  async blameFile(serverId: string, projectPath: string, ref: string, filePath: string, startLine: number, endLine: number): Promise<string> {
    const from = Math.max(1, startLine);
    const to = Math.max(from, Math.min(from + 40, endLine));
    const encodedProject = encodeURIComponent(projectPath);
    const encodedFile = encodeURIComponent(filePath);
    const ranges = await this.rest<
      {
        commit?: { short_id?: string; id?: string; author_name?: string; authored_date?: string; committed_date?: string };
        lines?: string[];
      }[]
    >(
      serverId,
      `/projects/${encodedProject}/repository/files/${encodedFile}/blame?ref=${encodeURIComponent(ref)}&range%5Bstart%5D=${from}&range%5Bend%5D=${to}`
    );

    if (!Array.isArray(ranges) || ranges.length === 0) {
      return '(no blame output)';
    }

    const output: string[] = [];
    let lineNo = from;
    for (const range of ranges) {
      const sha = range.commit?.short_id ?? range.commit?.id?.slice(0, 8) ?? '0000000';
      const author = range.commit?.author_name ?? 'unknown';
      const date = (range.commit?.authored_date ?? range.commit?.committed_date ?? '').slice(0, 10) || 'unknown';
      for (const line of range.lines ?? []) {
        output.push(`${sha} (${author} ${date} ${String(lineNo).padStart(4)}) ${line}`);
        lineNo++;
      }
    }

    return output.length > 0 ? output.join('\n') : '(no blame output)';
  }

  private async fetchDiscussions(serverId: string, projectPath: string, iid: number): Promise<CommentThread[]> {
    const encoded = encodeURIComponent(projectPath);
    const discussions = await this.rest<GitLabDiscussionDto[]>(serverId, `/projects/${encoded}/merge_requests/${iid}/discussions?per_page=100`);
    const currentAccount = (await this.auth.getGitLabCredential(serverId))?.account || undefined;

    return discussions
      .filter((discussion) => discussion.notes.some((note) => !note.system && note.position))
      .map((discussion) => this.toThread(discussion, currentAccount));
  }

  private toThread(discussion: GitLabDiscussionDto, currentAccount?: string): CommentThread {
    const userNotes = discussion.notes.filter((note) => !note.system);
    const root = userNotes[0];
    const pos = root?.position;
    const isOld = pos?.old_line != null && pos?.new_line == null;
    const line = isOld ? (pos?.old_line ?? 1) : (pos?.new_line ?? pos?.old_line ?? 1);
    const viewer = currentAccount?.replace(/^@/, '').toLowerCase();

    return {
      id: discussion.id,
      filePath: pos?.new_path ?? pos?.old_path ?? '',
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

  private async rest<T = unknown>(serverId: string, path: string, init: RequestInit = {}): Promise<T> {
    const server = this.auth.getGitLabServer(serverId);
    if (!server) {
      throw new Error(`Unknown GitLab server: ${serverId}`);
    }

    const token = await this.auth.requireGitLabToken(serverId);
    const response = await this.fetchFn(`${server.baseUrl}/api/v4${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {})
      }
    });

    if (response.status === 401) {
      this.auth.markNeedsReauth('gitlab', serverId);
      throw new Error(`${server.label} session expired. Please sign in again.`);
    }

    if (response.status === 403) {
      const text = await response.text().catch(() => '');
      if (isInsufficientScopeError(text)) {
        this.auth.markNeedsReauth('gitlab', serverId);
        throw new Error(
          `${server.label} token is missing required API scopes (needs api or read_api). Sign in again with a Personal Access Token or an OAuth app that grants api access.`
        );
      }

      throw new Error(`GitLab API error (${response.status}): ${text.slice(0, 240)}`);
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`GitLab API error (${response.status}): ${text.slice(0, 240)}`);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return (await response.json()) as T;
  }

  private async restRaw(serverId: string, path: string): Promise<string> {
    const server = this.auth.getGitLabServer(serverId);
    if (!server) {
      throw new Error(`Unknown GitLab server: ${serverId}`);
    }

    const token = await this.auth.requireGitLabToken(serverId);
    const response = await this.fetchFn(`${server.baseUrl}/api/v4${path}`, {
      headers: {
        Authorization: `Bearer ${token}`
      }
    });

    if (response.status === 401) {
      this.auth.markNeedsReauth('gitlab', serverId);
      throw new Error(`${server.label} session expired. Please sign in again.`);
    }

    if (response.status === 404) {
      return '';
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`GitLab API error (${response.status}): ${text.slice(0, 240)}`);
    }

    return response.text();
  }
}
