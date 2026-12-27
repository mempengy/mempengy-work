import type { MainFeature } from '@mempengy/feature-api/main';
import { git } from '@mempengy/shared/features/git/shared';
import { gitTools, gitWriteTools } from './tools';

/** In a code chat's prompt: how to look at the repository, and what the chat may not do to it. */
const GIT_NOTE = `Look at the repository with git_status, git_diff, git_log, git_show and git_blame; they only read. Change it only when the user asks: git_add, git_commit and git_switch stage, commit and change branch (they wait for approval). You cannot push, reset, rebase, stash or delete branches; never rewrite history, force-push or discard the user's uncommitted work, and if the user wants any of that, tell them the command to run themselves. Do not edit anything under .git. When a helper made a change for you, read it with git_diff before you reply or go on.`;

export const gitMain: MainFeature = {
  manifest: git,
  setup: () => ({
    tools: () => [...gitTools(), ...gitWriteTools()],
    agentExtension: {
      promptNoteInEveryMode: (toolNames) => (toolNames.has('git_status') ? `\n\n${GIT_NOTE}` : ''),
      nudges: (toolNames) =>
        toolNames.has('git_status')
          ? [
              {
                name: 'git',
                command: /^git\s+(-C\s+\S+\s+)?(status|diff|log|show|blame)\b/,
                tip: 'git_status, git_diff, git_log, git_show and git_blame read the repository without asking for approval and return output sized for you. Use them instead of git in bash.'
              }
            ]
          : []
    }
  })
};
