import type { RendererFeature } from '@mempengy/feature-api/renderer';
import { plainGit } from '@mempengy/shared/features/plain-git/shared';
import { Server } from 'lucide-react';

export const plainGitRenderer: RendererFeature = {
  manifest: plainGit,
  gitProviders: [
    {
      id: 'plain-git',
      name: 'Git server',
      icon: Server,
      baseUrlExample: 'https://git.example.com'
    }
  ]
};
