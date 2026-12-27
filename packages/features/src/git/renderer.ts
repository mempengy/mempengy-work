import type { RendererFeature } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/git/copy';
import { git } from '@mempengy/shared/features/git/shared';

const nameOf = (path: string) => path.split('/').filter(Boolean).pop() ?? path;

export const gitRenderer: RendererFeature = {
  manifest: git,
  toolWords: {
    git_status: [...copy.status],
    git_diff: [...copy.diff],
    git_log: [...copy.log],
    git_show: [...copy.show],
    git_blame: [...copy.blame, (arg) => nameOf(arg('path')) || copy.unnamedFile],
    git_add: [...copy.add],
    git_commit: [...copy.commit],
    git_switch: [...copy.switch, (arg) => arg('branch')]
  }
};
