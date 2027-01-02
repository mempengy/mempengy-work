import type { RendererFeature } from '@mempengy/feature-api/renderer';
import { github } from '@mempengy/shared/features/github/shared';
import { GitHubIcon } from './GitHubIcon';

export const githubRenderer: RendererFeature = {
  manifest: github,
  gitProviders: [
    {
      id: 'github',
      name: 'GitHub',
      selfHostedName: 'GitHub Enterprise',
      icon: GitHubIcon,
      changeRequest: { one: 'pull request', many: 'pull requests', short: 'PR', numbered: (number) => `#${number}` },
      filterLabels: { review_requested: 'Review requested', authored: 'Authored', open: 'All open' },
      tokenHint: 'A classic token with the repo scope, or a fine-grained one that can read code and pull requests.',
      baseUrlExample: 'https://github.example.com'
    }
  ]
};
