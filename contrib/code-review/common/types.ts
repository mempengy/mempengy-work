export type ReviewSource = 'git' | 'github' | 'gitlab';

export type DiffLayout = 'unified' | 'split';

export type DiffSide = 'old' | 'new';

export type DiffFileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export type FindingSeverity = 'bug' | 'idea';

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

export interface PrivateNote {
  id: string;
  sessionId: string;
  remoteThreadId: string | null;
  /** The finding this note replies to, or null for a finding or a question asked on its own. */
  parentNoteId: string | null;
  filePath: string;
  side: DiffSide;
  line: number;
  role: 'user' | 'assistant';
  severity: FindingSeverity | null;
  shortTitle?: string;
  body: string;
  suggestedReply: string | null;
  createdAt: number;
}

export interface ReviewRun {
  id: string;
  sessionId: string;
  status: 'running' | 'done' | 'cancelled' | 'error';
  summary: string;
  error?: string;
  createdAt: number;
  finishedAt?: number;
}

export interface ReviewSessionSummary {
  id: string;
  source: ReviewSource;
  title: string;
  repoPath: string | null;
  hostId: string | null;
  repoSlug: string | null;
  externalId: string | null;
  baseRef: string;
  headRef: string;
  viewedFiles: string[];
  updatedAt: number;
  openCommentCount?: number;
}

export type RemotePullState = 'open' | 'merged';

export interface MatchedRemotePull {
  source: 'github' | 'gitlab';
  serverId?: string;
  repoSlug: string;
  number: number;
  title: string;
  url: string;
  state: RemotePullState;
  matchKind: 'exact' | 'merged_commit' | 'branch_diverged';
}

export interface LoadedReview {
  session: ReviewSessionSummary;
  description: string;
  url?: string;
  remoteState?: RemotePullState;
  /** Set when a local diff has unpushed commits on a branch that already has a remote PR/MR. */
  linkedPullHint?: MatchedRemotePull;
  diffRefs?: { baseSha: string; startSha: string; headSha: string };
  files: DiffFile[];
  threads: CommentThread[];
  privateNotes: PrivateNote[];
  latestRun: ReviewRun | null;
  estimatedTokens: number;
}

export interface AuthStatus {
  isConnected: boolean;
  account?: string;
  needsReauth?: boolean;
}

export interface GitLabServerView {
  id: string;
  baseUrl: string;
  label: string;
  clientId?: string;
  auth: AuthStatus;
}

export interface CodeReviewConfigView {
  diffLayout: DiffLayout;
  showPrivateNotes: boolean;
  reviewModel: string | null;
  reviewSkillIds: string[];
  githubAuth: AuthStatus;
  gitlabServers: GitLabServerView[];
  gitlabRedirectUri: string;
  isKeychainAvailable: boolean;
}

export interface AuthFlowStart {
  flowId: string;
  kind: 'device' | 'pkce' | 'pat_required';
  userCode?: string;
  verificationUri?: string;
  expiresAt?: number;
  reason?: string;
}

export interface GitRefsResult {
  repoPath: string;
  currentBranch: string | null;
  branches: string[];
  tags: string[];
  hasUncommitted: boolean;
}

export interface DetectedRemote {
  source: 'github' | 'gitlab';
  host: string;
  repoSlug: string;
  serverId?: string;
}

export interface RemoteRepoItem {
  slug: string;
  label: string;
  defaultBranch?: string;
}

export interface RemotePullItem {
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

export interface ReviewSkillItem {
  id: string;
  name: string;
  description: string;
  estimatedTokens: number;
}
