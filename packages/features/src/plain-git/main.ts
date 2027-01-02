/** Plain git servers over HTTPS as a git provider. It has no tools or window calls of its own. */
import type { MainFeature } from '@mempengy/feature-api/main';
import { plainGit } from '@mempengy/shared/features/plain-git/shared';
import { plainGitProvider } from './provider';

export const plainGitMain: MainFeature = {
  manifest: plainGit,
  gitProviders: [plainGitProvider]
};
