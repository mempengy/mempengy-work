// What code review does with stored data and the person's accounts alone: the handlers that need no repository and no open review. The
// window calls of a running app are made of the same ones.
import { implementPart, type ControlContext, type ControlHalf, type FeatureContext } from '@mempengy/feature-api/main';
import type { ReviewSkillItem } from '@mempengy/shared/features/code-review/common/types';
import { codeReviewContract } from '@mempengy/shared/features/code-review/shared';
import { codeReviewData } from '../data';
import type { CodeReviewData } from '../data/operations';
import { ReviewAuthManager } from './auth';
import { GitHubProvider } from './github-provider';
import { GitLabProvider } from './gitlab-provider';

/** Sign-ins and what is listed with them. */
export const accountHandlers = (auth: ReviewAuthManager, github: GitHubProvider, gitlab: GitLabProvider) => ({
  getConfig: () => auth.getConfigView(),
  setPreferences: (patch: Parameters<ReviewAuthManager['setPreferences']>[0]) => auth.setPreferences(patch),
  startGitHubSignIn: () => auth.startGitHubSignIn(),
  signInGitHubWithToken: (token: string) => auth.signInGitHubWithToken(token),
  cancelSignIn: (flowId: string) => auth.cancelSignIn(flowId),
  signOutGitHub: () => auth.signOutGitHub(),
  saveGitLabServer: (input: Parameters<ReviewAuthManager['saveGitLabServer']>[0]) => auth.saveGitLabServer(input),
  removeGitLabServer: (serverId: string) => auth.removeGitLabServer(serverId),
  startGitLabSignIn: (serverId: string) => auth.startGitLabSignIn(serverId),
  signInGitLabWithToken: ({ serverId, token }: { serverId: string; token: string }) => auth.signInGitLabWithToken(serverId, token),
  signOutGitLab: (serverId: string) => auth.signOutGitLab(serverId),
  listGitHubRepos: () => github.listRepos(),
  listGitHubPrs: (query: Parameters<GitHubProvider['listPullRequests']>[0]) => github.listPullRequests(query),
  listGitLabProjects: (serverId: string) => gitlab.listProjects(serverId),
  listGitLabMrs: (query: Parameters<GitLabProvider['listMergeRequests']>[0]) => gitlab.listMergeRequests(query)
});

/** What is kept of earlier reviews, and the skills a review may be given. */
export const recordHandlers = (skills: FeatureContext['skills'], kept: CodeReviewData) => ({
  listSkills: (repoPath?: string | null): ReviewSkillItem[] =>
    skills
      .list(repoPath ?? null)
      .filter((skill) => skill.enabled && !skill.error)
      .map((skill) => {
        let estimatedTokens = 250;
        try {
          const body = skills.read(skill.id, repoPath ?? null);
          estimatedTokens = Math.max(50, Math.ceil(body.length / 4));
        } catch {
          // Keep fallback estimate
        }

        return { id: skill.id, name: skill.name, description: skill.description, estimatedTokens };
      }),
  listRecentSessions: (source?: Parameters<CodeReviewData['sessions']['list']>[0]) => kept.sessions.list(source),
  setFileViewed: ({ sessionId, filePath, viewed }: { sessionId: string; filePath: string; viewed: boolean }) =>
    kept.sessions.setFileViewed(sessionId, filePath, viewed),
  dismissPrivateNote: ({ noteId }: { noteId: string }) => kept.notes.dismiss(noteId)
});

export function codeReviewControl(context: ControlContext): ControlHalf {
  const kept = context.dataClient(codeReviewData.operations);
  const auth = new ReviewAuthManager(context, context.fetch);

  return {
    ipc: implementPart(codeReviewContract, {
      ...accountHandlers(auth, new GitHubProvider(auth, context.fetch), new GitLabProvider(auth, context.fetch)),
      ...recordHandlers(context.skills, kept)
    }),
    dispose: () => auth.dispose()
  };
}
