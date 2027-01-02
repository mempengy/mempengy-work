// What code review does with stored data and the person's accounts alone: the handlers that need no repository and no open review. The
// window calls of a running app are made of the same ones.
import { implementPart, type ControlContext, type ControlHalf, type FeatureContext } from '@mempengy/feature-api/main';
import type { ReviewSkillItem } from '@mempengy/shared/features/code-review/common/types';
import { codeReviewContract } from '@mempengy/shared/features/code-review/shared';
import { codeReviewData } from '../data';
import type { CodeReviewData } from '../data/operations';
import { buildConfigView, writePreferences } from './preferences';

/** Preferences and remote listing via Core's `gitHosting`. */
export const accountHandlers = (context: Pick<FeatureContext, 'settings' | 'gitHosting'>) => ({
  getConfig: () => buildConfigView(context.settings, context.gitHosting),
  setPreferences: async (patch: Parameters<typeof writePreferences>[1]) => {
    writePreferences(context.settings, patch);

    return buildConfigView(context.settings, context.gitHosting);
  },
  listRepos: async (serverId: string) => {
    const api = await context.gitHosting?.review(serverId);
    if (!api) {
      throw new Error('Sign in to this server first.');
    }

    return api.listRepos();
  },
  listChangeRequests: async (query: { serverId: string; repo?: string; filter: string; search?: string }) => {
    const api = await context.gitHosting?.review(query.serverId);
    if (!api) {
      throw new Error('Sign in to this server first.');
    }

    return api.listChangeRequests({ repo: query.repo, filter: query.filter, search: query.search });
  }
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

  return {
    ipc: implementPart(codeReviewContract, {
      ...accountHandlers(context),
      ...recordHandlers(context.skills, kept)
    }),
    dispose: () => undefined
  };
}
