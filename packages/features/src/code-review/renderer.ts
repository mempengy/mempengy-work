import { GitPullRequest } from 'lucide-react';
import type { RendererFeature } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { codeReview } from '@mempengy/shared/features/code-review/shared';
import { isCodeReviewBusy } from './window/state';

export const codeReviewRenderer: RendererFeature = {
  manifest: codeReview,
  pages: [
    {
      id: 'contrib:code-review',
      label: copy.title,
      icon: GitPullRequest,
      modes: ['code'],
      isBusy: isCodeReviewBusy,
      load: () => import('./window/CodeReviewWorkspace')
    }
  ],
  preview: {
    getConfig: () => ({
      diffLayout: 'unified',
      showPrivateNotes: true,
      reviewModel: null,
      reviewSkillIds: [],
      servers: []
    }),
    listSkills: () => [],
    listRecentSessions: () => []
  }
};
