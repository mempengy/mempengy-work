import { createMiddleware, ToolMessage } from 'langchain';
import { textOf } from './messages';

interface Nudge {
  name: string;
  /** True for a bash command that a dedicated tool does better. Only commands that start with the tool: a grep inside a pipeline filters output, which is fine. */
  matches: (command: string) => boolean;
  tip: string;
}

const NUDGES: Nudge[] = [
  {
    name: 'git',
    matches: (command) => /^\s*git\s+(-C\s+\S+\s+)?(status|diff|log|show|blame)\b/.test(command),
    tip: 'git_status, git_diff, git_log, git_show and git_blame read the repository without asking for approval and return output sized for you. Use them instead of git in bash.'
  },
  {
    name: 'search',
    matches: (command) => /^\s*(grep|egrep|fgrep|rg|ag|find)\s/.test(command),
    tip: 'search (text, with regular expressions) and find_files (by name) skip .git, node_modules and ignored files, and need no approval. Use them to find code, and keep bash for running things.'
  },
  {
    name: 'ast-grep',
    matches: (command) => /^\s*(ast-grep|sg)\s/.test(command),
    tip: 'ast_search runs ast-grep structurally without asking for approval and returns output sized for you. Use it instead of running ast-grep or sg in bash.'
  }
];

const MAX_PER_CHAT = 3;

/**
 * The prompt already says to use the dedicated tools, and models still reach for bash. This adds a short tip to the result of a bash
 * command that one of them would have done better, a few times per chat so it stays out of the way once it has been heard.
 */
export function toolNudges() {
  const given = new Map<string, number>();

  return createMiddleware({
    name: 'toolNudges',
    wrapToolCall: async (request, handler) => {
      const result = await handler(request);
      try {
        if (request.toolCall.name !== 'bash' || !(result instanceof ToolMessage)) {
          return result;
        }

        const command = String((request.toolCall.args as { command?: unknown } | undefined)?.command ?? '');
        const nudge = NUDGES.find((candidate) => candidate.matches(command));
        if (!nudge) {
          return result;
        }

        const thread = String((request.runtime as { configurable?: { thread_id?: unknown } } | undefined)?.configurable?.thread_id ?? '');
        const key = `${thread}:${nudge.name}`;
        const count = given.get(key) ?? 0;
        if (count >= MAX_PER_CHAT) {
          return result;
        }

        given.set(key, count + 1);

        return new ToolMessage({
          content: `${textOf(result.content)}\n\n[Tip: ${nudge.tip}]`,
          tool_call_id: result.tool_call_id,
          name: result.name,
          status: result.status
        });
      } catch {
        return result;
      }
    }
  });
}
