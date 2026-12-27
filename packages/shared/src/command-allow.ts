import { destructiveCommand } from './destructive';
import { categoryOf } from './policy';

/**
 * Command allowlists: a project can remember "always allow `npm test`" so that command stops asking. Matching is by whole words
 * at the start of the command, and only for plain commands: anything that could chain or substitute another command never matches.
 */

/** Characters that let one command run another or change what it means (chaining, pipes, redirects, substitution, line breaks). */
const UNSAFE = /[;&|<>`$()\\\n\r]/;

/** The words a command starts with, for matching. */
const words = (text: string) => text.trim().split(/\s+/).filter(Boolean);

/** What to remember for this call, or null when it cannot be allowed for good. `run_checks` is allowed as a whole. */
export function allowKey(tool: string, args: Record<string, unknown> | undefined): string | null {
  if (tool === 'run_checks') {
    return 'run_checks';
  }

  if (categoryOf(tool) !== 'command') {
    return null;
  }

  const command = typeof args?.command === 'string' ? args.command : '';

  return isAllowableCommand(command, args) ? allowedPrefix(command) : null;
}

/** Whether a command may be remembered at all. */
function isAllowableCommand(command: string, args: Record<string, unknown> | undefined): boolean {
  if (!command.trim() || UNSAFE.test(command)) {
    return false;
  }

  // Network, listening and unsandboxed runs are one-off decisions; they are never allowed for good.
  if (args?.network || args?.listen || args?.unsandboxed) {
    return false;
  }

  // A command that cannot be undone asks every time.
  return !destructiveCommand(command);
}

/** The words of a command that are remembered: the program, its subcommand, and the script name of a package runner. */
function allowedPrefix(command: string): string {
  const tokens = words(command);
  const runner = /^(npm|pnpm|yarn|bun)$/.test(tokens[0]) && tokens[1] === 'run';
  const hasSubcommand = tokens[1] && !/^-|[/.]/.test(tokens[1]);
  let length = hasSubcommand ? 2 : 1;
  if (runner && tokens[2]) {
    length = 3;
  }

  return tokens.slice(0, length).join(' ');
}

/** Whether a call is covered by the project's allowlist. A shell command must start with an allowed prefix, word for word. */
export function commandAllowed(tool: string, args: Record<string, unknown> | undefined, allowed: readonly string[]): boolean {
  if (!allowed.length) {
    return false;
  }

  if (tool === 'run_checks') {
    return allowed.includes('run_checks');
  }

  if (categoryOf(tool) !== 'command') {
    return false;
  }

  if (args?.network || args?.listen || args?.unsandboxed) {
    return false;
  }

  const command = typeof args?.command === 'string' ? args.command : '';
  if (!command.trim() || UNSAFE.test(command)) {
    return false;
  }

  const tokens = words(command);

  return allowed.some((prefix) => {
    const prefixTokens = words(prefix);

    return prefixTokens.length > 0 && prefix !== 'run_checks' && prefixTokens.length <= tokens.length && prefixTokens.every((word, i) => tokens[i] === word);
  });
}
