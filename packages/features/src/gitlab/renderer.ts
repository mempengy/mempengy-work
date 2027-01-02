import type { RendererFeature } from '@mempengy/feature-api/renderer';
import { gitlab } from '@mempengy/shared/features/gitlab/shared';
import { GitLabIcon } from './GitLabIcon';

export const gitlabRenderer: RendererFeature = {
  manifest: gitlab,
  gitProviders: [
    {
      id: 'gitlab',
      name: 'GitLab',
      selfHostedName: 'GitLab self-managed',
      icon: GitLabIcon,
      changeRequest: { one: 'merge request', many: 'merge requests', short: 'MR', numbered: (number) => `!${number}` },
      filterLabels: { assigned: 'Assigned to me', authored: 'Authored', open: 'All open' },
      tokenHint: 'A personal access token with the api scope (read_api is enough to review without commenting).',
      baseUrlExample: 'https://gitlab.example.com'
    }
  ]
};
