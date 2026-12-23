import { isAbsolute, resolve, sep } from 'node:path';
import { createMiddleware, ToolMessage } from 'langchain';
import type { ThreadMode } from '../../shared/events';
import { textOf } from './messages';
import { simpleCommands, type SimpleCommand } from './read-only-shell';
import { foldersOf } from './roots';

interface Nudge {
  name: string;
  /** True for a bash command that a dedicated tool does better. */
  matches: (command: string, roots: string[]) => boolean;
  tip: string;
}

/** What each kind of chat has for reading, listing and searching files. */
const FILE_TOOLS: Record<ThreadMode, string> = {
  code: 'the read_file, ls, search and find_files tools',
  work: 'the read_file, ls, grep and glob tools'
};

/** Adds to the bash description what not to use it for: the model reads it as it picks a tool. */
export function describeBash<TTool extends { name: string; description?: string }>(mode: ThreadMode, tools: TTool[]): TTool[] {
  const note = `Do not use it to read, list or search files (cat, head, tail, sed -n, ls, grep, find): use ${FILE_TOOLS[mode]}. Use it to run programs.`;

  return tools.map((tool) => {
    if (tool.name !== 'bash') {
      return tool;
    }

    return Object.assign(Object.create(Object.getPrototypeOf(tool)) as TTool, tool, { description: `${tool.description} ${note}` });
  });
}

/** Whether the file tools can open a path the shell was given: one in the chat's folders, written out in full or from the main one. */
function isReachable(path: string, roots: string[]): boolean {
  if (path.startsWith('~') || path.includes('$') || path.split('/').includes('..')) {
    return false;
  }

  return !isAbsolute(path) || roots.some((root) => resolve(path) === root || resolve(path).startsWith(root + sep));
}

const operandsOf = (args: string[]) => args.filter((arg) => !arg.startsWith('-') && !/^\+?\d+$/.test(arg));

/** The files a command only shows the text of. Empty when it does anything else, such as following a log or editing. */
function filesRead([name, ...args]: string[]): string[] {
  if (name === 'cat' || name === 'head' || name === 'nl') {
    return operandsOf(args);
  }

  if (name === 'tail') {
    const isFollowing = args.some((arg) => /^-[a-zA-Z]*[fF]|^--follow/.test(arg));

    return isFollowing ? [] : operandsOf(args);
  }

  if (name === 'sed') {
    const [flag, script, ...files] = args;

    return flag === '-n' && /^\d+(,(\d+|\$))?p$/.test(script ?? '') ? files : [];
  }

  return [];
}

/** `ls` with sizes, permissions or times shows what the ls tool does not. */
const isPlainListing = ([name, ...args]: string[]) => name === 'ls' && !args.some((arg) => /^-[a-zA-Z]*[lsSt]/.test(arg));

const SEARCHERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag']);

/** The paths a command names, leaving out a search's pattern. */
function pathsOf(words: string[]): string[] {
  const [name, ...args] = words;
  if (SEARCHERS.has(name)) {
    return operandsOf(args).slice(1);
  }

  if (name === 'find') {
    const firstFlag = args.findIndex((arg) => arg.startsWith('-'));

    return firstFlag < 0 ? args : args.slice(0, firstFlag);
  }

  if (name === 'sed') {
    return filesRead(words);
  }

  return operandsOf(args);
}

/** The commands of a line that do not filter another's output, when every file and folder they name is within reach of the file tools. */
function sources(commands: SimpleCommand[], roots: string[]): string[][] {
  const starts = commands.filter((command) => !command.isPiped).map((command) => command.words);
  const isWithinReach = starts.every((words) => pathsOf(words).every((path) => isReachable(path, roots)));

  return isWithinReach ? starts : [];
}

/** Commands that may sit beside a read without making the line more than a look at files. */
const HARMLESS = new Set(['cd', 'echo', 'pwd', 'true']);
const TRIMMERS = new Set(['head', 'tail', 'grep']);

/** Whether the whole line only looks at files and folders, and at least one of its commands is the kind asked about. */
function isOnlyLooking(command: string, roots: string[], isWanted: (words: string[]) => boolean): boolean {
  const commands = simpleCommands(command);
  if (!commands || commands.some((part) => part.isPiped && !TRIMMERS.has(part.words[0]))) {
    return false;
  }

  const starts = sources(commands, roots);
  const isAllLooking = starts.every((words) => HARMLESS.has(words[0]) || isPlainListing(words) || filesRead(words).length > 0);

  return isAllLooking && starts.some(isWanted);
}

/** Whether a command of the line starts with what the pattern names. A grep inside a pipeline filters output, which is fine. */
function hasCommand(command: string, roots: string[], pattern: RegExp): boolean {
  const commands = simpleCommands(command);
  if (!commands) {
    // A line with a redirect or a substitution is not split: only its start is judged.
    return pattern.test(command.trimStart());
  }

  return sources(commands, roots).some((words) => pattern.test(words.join(' ')));
}

const READ_NUDGES: Nudge[] = [
  {
    name: 'read',
    matches: (command, roots) => isOnlyLooking(command, roots, (words) => filesRead(words).length > 0),
    tip: 'Use the read_file tool to read files, with offset and limit for part of a long one, rather than cat, head, tail or sed in bash.'
  },
  {
    name: 'list',
    matches: (command, roots) => isOnlyLooking(command, roots, isPlainListing),
    tip: 'Use the ls tool to list a folder rather than ls in bash.'
  }
];

const SEARCH_PATTERN = /^(grep|egrep|fgrep|rg|ag|find)\s/;

const NUDGES: Record<ThreadMode, Nudge[]> = {
  code: [
    {
      name: 'git',
      matches: (command, roots) => hasCommand(command, roots, /^git\s+(-C\s+\S+\s+)?(status|diff|log|show|blame)\b/),
      tip: 'git_status, git_diff, git_log, git_show and git_blame read the repository without asking for approval and return output sized for you. Use them instead of git in bash.'
    },
    {
      name: 'search',
      matches: (command, roots) => hasCommand(command, roots, SEARCH_PATTERN),
      tip: 'search (text, with regular expressions) and find_files (by name) skip .git, node_modules and ignored files, and need no approval. Use them to find code, and keep bash for running things.'
    },
    {
      name: 'ast-grep',
      matches: (command, roots) => hasCommand(command, roots, /^(ast-grep|sg)\s/),
      tip: 'ast_search runs ast-grep structurally without asking for approval and returns output sized for you. Use it instead of running ast-grep or sg in bash.'
    },
    ...READ_NUDGES
  ],
  work: [
    {
      name: 'search',
      matches: (command, roots) => hasCommand(command, roots, SEARCH_PATTERN),
      tip: 'Use the grep tool to look for text in files and the glob tool to find files by name, and keep bash for running things.'
    },
    ...READ_NUDGES
  ]
};

const MAX_PER_CHAT = 3;

/**
 * The prompt already says to use the dedicated tools, and models still reach for bash. This adds a short tip to the result of a bash
 * command that one of them would have done better, a few times per chat so it stays out of the way once it has been heard.
 */
export function toolNudges(mode: ThreadMode = 'code') {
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
        const config = request.runtime as { configurable?: { thread_id?: unknown; workspace?: string } } | undefined;
        const workspace = config?.configurable?.workspace;
        const roots = [...(workspace ? [workspace] : []), ...foldersOf(config)];
        const nudge = NUDGES[mode].find((candidate) => candidate.matches(command, roots));
        if (!nudge) {
          return result;
        }

        const key = `${String(config?.configurable?.thread_id ?? '')}:${nudge.name}`;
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
