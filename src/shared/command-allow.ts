import { destructiveCommand } from './destructive';
import { categoryOf } from './policy';

/**
 * Command allowlists: a project can remember "always allow `npm test`" so that command stops asking. Matching is by whole words
 * at the start of the command, and only for plain commands: anything that could chain or substitute another command never matches.
 */

/** Characters that let one command run another or change what it means (chaining, pipes, redirects, substitution, line breaks). */
const UNSAFE = /[;&|<>`$()\\\n\r]/;

/** The words a command starts with, for matching. */
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);

/** What to remember for this call, or null when it cannot be allowed for good. `run_checks` is allowed as a whole. */
export function allowKey(tool: string, args: Record<string, unknown> | undefined): string | null {
  if (tool === 'run_checks') {
    return 'run_checks';
  }

  if (categoryOf(tool) !== 'command') {
    return null;
  }

  const command = typeof args?.command === 'string' ? args.command : '';
  if (!command.trim() || UNSAFE.test(command)) {
    return null;
  }

  // Network and unsandboxed runs are one-off decisions; they are never allowed for good.
  if (args?.network || args?.unsandboxed) {
    return null;
  }

  // A command that cannot be undone asks every time.
  if (destructiveCommand(command)) {
    return null;
  }

  const w = words(command);
  const runner = /^(npm|pnpm|yarn|bun)$/.test(w[0]) && w[1] === 'run';
  const n = runner && w[2] ? 3 : w[1] && !/^-|[/.]/.test(w[1]) ? 2 : 1;

  return w.slice(0, n).join(' ');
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

  if (args?.network || args?.unsandboxed) {
    return false;
  }

  const command = typeof args?.command === 'string' ? args.command : '';
  if (!command.trim() || UNSAFE.test(command)) {
    return false;
  }

  const w = words(command);

  return allowed.some((prefix) => {
    const p = words(prefix);

    return p.length > 0 && prefix !== 'run_checks' && p.length <= w.length && p.every((word, i) => w[i] === word);
  });
}
