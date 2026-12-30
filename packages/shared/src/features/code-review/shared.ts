import { defineContract, type FeatureManifest } from '../../feature-api/contract';
import type {
  AuthFlowStart,
  AuthStatus,
  CodeReviewConfigView,
  CommentThread,
  DetectedRemote,
  DiffLayout,
  DiffSide,
  GitLabServerView,
  GitRefsResult,
  LoadedReview,
  MatchedRemotePull,
  PrivateNote,
  RemotePullItem,
  RemoteRepoItem,
  ReviewRun,
  ReviewSessionSummary,
  ReviewSkillItem,
  ReviewSource
} from './common/types';

export const codeReview: FeatureManifest = {
  id: 'code-review'
};

export interface CreateCommentInput {
  sessionId: string;
  filePath: string;
  side: DiffSide;
  lineStart: number;
  lineEnd?: number;
  body: string;
}

export interface CodeReviewApi {
  getConfig: () => CodeReviewConfigView;
  setPreferences: (patch: {
    diffLayout?: DiffLayout;
    showPrivateNotes?: boolean;
    reviewModel?: string | null;
    reviewSkillIds?: string[];
  }) => CodeReviewConfigView;
  listSkills: (repoPath?: string | null) => ReviewSkillItem[];

  // OAuth 2.0 (GitHub Device Flow + GitLab PKCE / DCR) & Personal Access Token fallback
  startGitHubSignIn: () => Promise<AuthFlowStart>;
  signInGitHubWithToken: (token: string) => Promise<AuthStatus>;
  cancelSignIn: (flowId: string) => void;
  signOutGitHub: () => AuthStatus;
  saveGitLabServer: (input: { id?: string; baseUrl: string; label?: string; clientId?: string }) => GitLabServerView[];
  removeGitLabServer: (serverId: string) => GitLabServerView[];
  startGitLabSignIn: (serverId: string) => Promise<AuthFlowStart>;
  signInGitLabWithToken: (input: { serverId: string; token: string }) => Promise<GitLabServerView[]>;
  signOutGitLab: (serverId: string) => GitLabServerView[];

  // Launcher & discovery
  openUrl: (input: { url: string; localRepoPath?: string | null }) => Promise<LoadedReview>;
  listRecentSessions: (source?: ReviewSource) => ReviewSessionSummary[];
  listGitRefs: (repoPath: string) => Promise<GitRefsResult>;
  detectRemote: (repoPath: string) => Promise<DetectedRemote | null>;
  detectLocalPull: (input: { repoPath: string; baseRef: string; headRef: string }) => Promise<MatchedRemotePull | null>;
  listGitHubRepos: () => Promise<RemoteRepoItem[]>;
  listGitHubPrs: (query: { repo?: string; filter: 'review_requested' | 'authored' | 'open'; search?: string }) => Promise<RemotePullItem[]>;
  listGitLabProjects: (serverId: string) => Promise<RemoteRepoItem[]>;
  listGitLabMrs: (query: { serverId: string; project?: string; filter: 'assigned' | 'authored' | 'open'; search?: string }) => Promise<RemotePullItem[]>;

  // Diff loading
  loadGitDiff: (input: { repoPath: string; baseRef: string; headRef: string }) => Promise<LoadedReview>;
  loadGitHubPr: (input: { owner: string; repo: string; number: number; localRepoPath?: string | null }) => Promise<LoadedReview>;
  loadGitLabMr: (input: { serverId: string; projectPath: string; iid: number; localRepoPath?: string | null }) => Promise<LoadedReview>;
  setFileViewed: (input: { sessionId: string; filePath: string; viewed: boolean }) => string[];

  // Public / Local thread actions
  createComment: (input: CreateCommentInput) => Promise<CommentThread>;
  replyComment: (input: { sessionId: string; threadId: string; body: string }) => Promise<CommentThread>;
  setThreadResolved: (input: { sessionId: string; threadId: string; resolved: boolean }) => Promise<CommentThread>;
  deleteComment: (input: { sessionId: string; threadId: string; commentId: string }) => Promise<{ threadDeleted: boolean }>;

  // Private AI notes & Full Diff Review (strictly local)
  askPrivateNote: (input: {
    sessionId: string;
    remoteThreadId?: string;
    /** The finding being answered, so the reply stays with it. */
    parentNoteId?: string;
    filePath: string;
    side: DiffSide;
    line: number;
    question: string;
    modelRef?: string | null;
  }) => Promise<{ runId: string; userNote: PrivateNote }>;
  /** Every line of the file as the review shows it, for opening the unchanged lines between hunks. Null when it cannot be read. */
  readFileLines: (input: { sessionId: string; filePath: string }) => Promise<string[] | null>;
  dismissPrivateNote: (input: { sessionId: string; noteId: string }) => void;
  startFullDiffReview: (input: { sessionId: string; modelRef?: string | null; skillIds?: string[]; instructions?: string }) => Promise<{ runId: string }>;
  cancelReviewRun: (runId: string) => void;
}

export interface CodeReviewEvents {
  authState: {
    provider: 'github' | 'gitlab';
    serverId?: string;
    status: AuthStatus;
    error?: string;
  };
  noteChunk: { runId: string; sessionId: string; noteId: string; delta: string };
  noteDone: { runId: string; sessionId: string; note: PrivateNote };
  localCommentAdded: { sessionId: string; threadId: string; thread: CommentThread };
  reviewProgress: {
    runId: string;
    sessionId: string;
    analyzedFiles: number;
    totalFiles: number;
    currentFile?: string;
    phase: 'syncing' | 'starting' | 'checking' | 'synthesizing';
  };
  reviewFinding: { runId: string; sessionId: string; note: PrivateNote };
  reviewDone: { runId: string; sessionId: string; run: ReviewRun };
  runError: { runId: string; sessionId: string; message: string };
  /** Pushed when a local git review matches a remote PR/MR by commit SHA and auto-upgrades in place. */
  reviewLinked: { previousSessionId: string; review: LoadedReview };
  /** Pushed when a local git diff has unpushed commits on a branch with an existing remote PR/MR. */
  reviewPullHint: { sessionId: string; hint: MatchedRemotePull };
}

export const codeReviewContract = defineContract<CodeReviewApi, CodeReviewEvents>(codeReview.id, {
  placement: {
    getConfig: 'control',
    setPreferences: 'control',
    listSkills: 'control',
    openUrl: 'container',
    listRecentSessions: 'control',
    setFileViewed: 'control',
    dismissPrivateNote: 'control',
    startGitHubSignIn: 'control',
    signInGitHubWithToken: 'control',
    cancelSignIn: 'control',
    signOutGitHub: 'control',
    saveGitLabServer: 'control',
    removeGitLabServer: 'control',
    startGitLabSignIn: 'control',
    signInGitLabWithToken: 'control',
    signOutGitLab: 'control',
    listGitHubRepos: 'control',
    listGitHubPrs: 'control',
    listGitLabProjects: 'control',
    listGitLabMrs: 'control',
    listGitRefs: 'container',
    detectRemote: 'container',
    detectLocalPull: 'container',
    loadGitDiff: 'container',
    readFileLines: 'container',
    startFullDiffReview: 'container',
    cancelReviewRun: 'container',
    loadGitHubPr: 'container',
    loadGitLabMr: 'container',
    askPrivateNote: 'container',
    createComment: 'container',
    replyComment: 'container',
    setThreadResolved: 'container',
    deleteComment: 'container'
  }
});
