/** GitHub as a git provider: how it signs in, is reached and reviews. It has no tools or window calls of its own. */
import type { MainFeature } from '@mempengy/feature-api/main';
import { github } from '@mempengy/shared/features/github/shared';
import { githubProvider } from './provider';

export const githubMain: MainFeature = {
  manifest: github,
  gitProviders: [githubProvider]
};
