/** Reading and changing the project's git repository: the tools the code agent uses instead of `git` in the shell. */
import type { ContribTool, FeatureManifest } from '../../src/feature-api/shared';

const reading: ContribTool = { effect: 'read', chats: ['code'], subagentRead: true, limits: { repeat: 'guard', rereadable: true } };
const changing: ContribTool = { effect: 'repo-change', chats: ['code'], limits: { repeat: 'guard', changes: true } };

export const git: FeatureManifest = {
  id: 'git',
  tools: {
    git_status: reading,
    git_diff: reading,
    git_log: reading,
    git_show: reading,
    git_blame: reading,
    git_add: changing,
    git_commit: changing,
    git_switch: changing
  }
};
