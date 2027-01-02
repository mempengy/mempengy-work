/** GitLab as a git provider: how it signs in, is reached and reviews. It has no tools or window calls of its own. */
import type { MainFeature } from '@mempengy/feature-api/main';
import { gitlab } from '@mempengy/shared/features/gitlab/shared';
import { gitlabProvider } from './provider';

export const gitlabMain: MainFeature = {
  manifest: gitlab,
  gitProviders: [gitlabProvider]
};
