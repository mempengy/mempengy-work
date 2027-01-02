// Code review's local display and AI preferences, plus the view of review-capable git servers from Core's `gitHosting`.
import type { FeatureContext, FeatureGitHosting } from '@mempengy/feature-api/main';
import type { CodeReviewConfigView, DiffLayout, ReviewServerView } from '@mempengy/shared/features/code-review/common/types';

export interface CodeReviewPreferences {
  diffLayout: DiffLayout;
  showPrivateNotes: boolean;
  reviewModel: string | null;
  reviewSkillIds: string[];
}

const DEFAULT_PREFERENCES: CodeReviewPreferences = {
  diffLayout: 'unified',
  showPrivateNotes: true,
  reviewModel: null,
  reviewSkillIds: []
};

export function readPreferences(settings: FeatureContext['settings']): CodeReviewPreferences {
  const stored = settings.read<CodeReviewPreferences>(DEFAULT_PREFERENCES);

  return {
    diffLayout: stored.diffLayout === 'split' ? 'split' : 'unified',
    showPrivateNotes: stored.showPrivateNotes !== false,
    reviewModel: typeof stored.reviewModel === 'string' ? stored.reviewModel : null,
    reviewSkillIds: Array.isArray(stored.reviewSkillIds) ? stored.reviewSkillIds.filter((id): id is string => typeof id === 'string') : []
  };
}

export function writePreferences(settings: FeatureContext['settings'], patch: Partial<CodeReviewPreferences>): CodeReviewPreferences {
  const current = readPreferences(settings);
  let diffLayout = current.diffLayout;
  if (patch.diffLayout !== undefined) {
    diffLayout = patch.diffLayout === 'split' ? 'split' : 'unified';
  }

  const next: CodeReviewPreferences = {
    diffLayout,
    showPrivateNotes: patch.showPrivateNotes !== undefined ? patch.showPrivateNotes : current.showPrivateNotes,
    reviewModel: patch.reviewModel !== undefined ? patch.reviewModel : current.reviewModel,
    reviewSkillIds: patch.reviewSkillIds !== undefined ? patch.reviewSkillIds : current.reviewSkillIds
  };
  settings.write(next);

  return next;
}

export async function buildConfigView(settings: FeatureContext['settings'], gitHosting: FeatureGitHosting | undefined): Promise<CodeReviewConfigView> {
  const prefs = readPreferences(settings);
  if (!gitHosting) {
    return { ...prefs, servers: [] };
  }

  const [allServers, accounts] = await Promise.all([gitHosting.servers(), gitHosting.accounts()]);
  const reviewServers = allServers.filter((server) => server.canReview && !server.problem);
  const servers: ReviewServerView[] = await Promise.all(
    reviewServers.map(async (server) => {
      const matching = accounts.filter((account) => account.serverId === server.id && account.method !== 'password');
      const working = matching.find((account) => !account.needsSignIn && !account.pathPrefix) ?? matching.find((account) => !account.needsSignIn);
      const account = working ?? matching[0] ?? null;
      const bound = working ? await gitHosting.review(server.id) : null;

      return {
        server,
        filters: bound?.filters ?? [],
        account,
        isConnected: Boolean(working),
        needsSignIn: Boolean(!working && account?.needsSignIn)
      };
    })
  );

  return { ...prefs, servers };
}
