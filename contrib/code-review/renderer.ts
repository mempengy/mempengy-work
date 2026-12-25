import { GitPullRequest } from 'lucide-preact';
import type { RendererFeature } from '../../src/feature-api/renderer';
import { copy } from './copy';
import { codeReview } from './shared';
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
      githubAuth: { isConnected: false, clientIdConfigured: false },
      gitlabServers: [{ id: 'gitlab.com', baseUrl: 'https://gitlab.com', label: 'gitlab.com', auth: { isConnected: false, clientIdConfigured: false } }],
      gitlabRedirectUri: 'http://127.0.0.1:43821/callback',
      isKeychainAvailable: true
    }),
    listSkills: () => [],
    listRecentSessions: () => []
  }
};
