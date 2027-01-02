import type {
  ChangeRequestMatch,
  ChangeRequestState,
  ChangeRequestSummary,
  CommentThread,
  DiffFile,
  DiffFileStatus,
  DiffHunk,
  DiffLine,
  DiffRefs,
  DiffSide,
  GitAccountInfo,
  GitServerInfo,
  RepoRef,
  ReviewFilter,
  ReviewRepo,
  ThreadComment
} from '../../../feature-api/shared';

export type {
  ChangeRequestMatch,
  ChangeRequestState,
  ChangeRequestSummary,
  CommentThread,
  DiffFile,
  DiffFileStatus,
  DiffHunk,
  DiffLine,
  DiffRefs,
  DiffSide,
  RepoRef,
  ReviewFilter,
  ReviewRepo,
  ThreadComment
};

export type ReviewSource = 'git' | 'remote';

export type DiffLayout = 'unified' | 'split';

export type FindingSeverity = 'bug' | 'idea';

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
  /** The git server id (`GitServer.id`) for remote reviews, or null for local git diffs. */
  hostId: string | null;
  repoSlug: string | null;
  externalId: string | null;
  baseRef: string;
  headRef: string;
  viewedFiles: string[];
  updatedAt: number;
  openCommentCount?: number;
}

export type RemotePullState = ChangeRequestState;

export type MatchedRemotePull = ChangeRequestMatch;

export interface LoadedReview {
  session: ReviewSessionSummary;
  description: string;
  url?: string;
  remoteState?: RemotePullState;
  /** Set when a local diff has unpushed commits on a branch that already has a remote change request. */
  linkedPullHint?: MatchedRemotePull;
  diffRefs?: DiffRefs;
  files: DiffFile[];
  threads: CommentThread[];
  privateNotes: PrivateNote[];
  latestRun: ReviewRun | null;
  estimatedTokens: number;
}

/** A review-capable git server and the user's connection status on it. */
export interface ReviewServerView {
  server: GitServerInfo;
  filters: ReviewFilter[];
  account: GitAccountInfo | null;
  isConnected: boolean;
  needsSignIn: boolean;
}

export interface CodeReviewConfigView {
  diffLayout: DiffLayout;
  showPrivateNotes: boolean;
  reviewModel: string | null;
  reviewSkillIds: string[];
  servers: ReviewServerView[];
}

export interface GitRefsResult {
  repoPath: string;
  currentBranch: string | null;
  branches: string[];
  tags: string[];
  hasUncommitted: boolean;
}

export type DetectedRemote = RepoRef;

export type RemoteRepoItem = ReviewRepo;

export type RemotePullItem = ChangeRequestSummary;

export interface ReviewSkillItem {
  id: string;
  name: string;
  description: string;
  estimatedTokens: number;
}
