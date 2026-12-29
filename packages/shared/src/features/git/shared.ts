/** Reading and changing the project's git repository: the tools the code agent uses instead of `git` in the shell. */
import type { ContribTool, FeatureManifest } from '../../feature-api/contract';

const reading: ContribTool = {
  effect: 'read',
  chats: ['code'],
  subagentRead: true,
  readsOnly: true,
  replacesCommand: 'git',
  limits: { repeat: 'guard', rereadable: true }
};
const changing: ContribTool = { effect: 'repo-change', chats: ['code'], limits: { repeat: 'guard', changes: true } };

export const git: FeatureManifest = {
  id: 'git',
  needsFilesHere: true,
  capabilities: ['agent-extension'],
  tools: {
    git_status: reading,
    git_diff: {
      ...reading,
      forReview: 'Read it with git_diff (working tree by default; staged: true for staged changes, or a base such as main..branch when you were told which).'
    },
    git_log: reading,
    git_show: { ...reading, forReview: 'Read a commit with git_show.' },
    git_blame: reading,
    git_add: changing,
    git_commit: changing,
    git_switch: changing
  }
};
