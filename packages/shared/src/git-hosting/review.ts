// What a git host's review API gives and takes, in words that fit every host: a change request is a pull request or a merge request, a
// thread is a review thread or a discussion. Providers produce these; code review shows them. Nothing here names a host.

export type DiffSide = 'old' | 'new';

export type DiffFileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface DiffLine {
  kind: 'context' | 'add' | 'del';
  oldLine: number | null;
  newLine: number | null;
  content: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
  isBinary: boolean;
  hunks: DiffHunk[];
}

export interface ThreadComment {
  id: string;
  author: string;
  role?: string;
  body: string;
  createdAt: number;
  isOwn: boolean;
  isAssistant?: boolean;
}

export interface CommentThread {
  id: string;
  filePath: string;
  side: DiffSide;
  lineStart: number;
  lineEnd: number;
  isResolved: boolean;
  isRemote: boolean;
  comments: ThreadComment[];
}

export type ChangeRequestState = 'open' | 'merged';

/** A repository on a server: `acme/app`, or a GitLab project path with its groups. */
export interface RepoRef {
  serverId: string;
  slug: string;
}

/** One change request on a server. */
export interface ChangeRequestRef extends RepoRef {
  number: number;
}

/** The commits a change request's diff is between. Line comments are pinned to them. */
export interface DiffRefs {
  baseSha: string;
  startSha: string;
  headSha: string;
}

export interface ChangeRequest {
  /** What the list and the tab show, with the host's own way of numbering (`PR #12 · Fix login`). */
  title: string;
  description: string;
  url: string;
  state: ChangeRequestState;
  baseRef: string;
  headRef: string;
  diffRefs: DiffRefs;
  /** The ref that fetches the head commit when the branch is gone (`refs/pull/12/head`). */
  headFetchRef: string;
  files: DiffFile[];
  threads: CommentThread[];
}

export interface ChangeRequestSummary {
  id: string;
  number: number;
  title: string;
  author: string;
  baseRef: string;
  headRef: string;
  repoSlug: string;
  url: string;
  updatedAt: number;
  isDraft: boolean;
  commentCount?: number;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
}

/** A change request found for a commit, and how well it matched. */
export interface ChangeRequestMatch extends ChangeRequestRef {
  title: string;
  url: string;
  state: ChangeRequestState;
  /** `branch_diverged`: the branch has commits that are not pushed yet, and its pushed head is this change request's. */
  matchKind: 'exact' | 'merged_commit' | 'branch_diverged';
}

/** What is known of the local branch when looking for its change request. */
export interface CommitContext {
  baseRef?: string;
  baseSha?: string;
  /** The branch's pushed head, when it differs from the commit looked for. */
  upstreamSha?: string;
}

export interface ReviewRepo {
  slug: string;
  label: string;
  defaultBranch?: string;
}

/** A way to list change requests: `review_requested`, `assigned`, `authored`, `open`. The provider's copy names it. */
export interface ReviewFilter {
  id: string;
  isDefault?: boolean;
}

export interface ChangeRequestQuery {
  repo?: string;
  filter: string;
  search?: string;
}

export interface NewThread {
  request: ChangeRequestRef;
  diffRefs: DiffRefs;
  filePath: string;
  side: DiffSide;
  line: number;
  body: string;
}

export interface ThreadRef {
  request: ChangeRequestRef;
  threadId: string;
}

export interface ThreadReply extends ThreadRef {
  /** The thread as it was shown, for hosts that reply to its first comment. */
  rootCommentId: string;
  body: string;
}

export interface CommentRef extends ThreadRef {
  commentId: string;
}

export interface LineRange {
  start: number;
  end: number;
}
