/**
 * Shell commands that cannot be undone from the app's snapshots, or that send data off the machine. The OS sandbox confines writes
 * to the workspace, so neither kind is stopped by it: a `git push` only needs the network, and a rewrite of history only needs `.git`.
 * Such a command asks in every mode but auto, and is never covered by the project's allowlist.
 */

/** Git subcommands that publish, or that rewrite or discard history or uncommitted work. */
const GIT_ALWAYS = new Set(['push', 'rebase', 'filter-branch', 'filter-repo', 'update-ref', 'replace', 'gc', 'prune', 'am']);
/** Programs that send what they are given to another machine. */
const SENDERS = new Set(['nc', 'ncat', 'netcat', 'socat', 'scp', 'sftp', 'ssh', 'ftp', 'telnet']);
/** `publish` and `upload` subcommands of package tools. */
const PUBLISHERS: Record<string, string[]> = {
  npm: ['publish'],
  pnpm: ['publish'],
  yarn: ['publish'],
  cargo: ['publish'],
  twine: ['upload'],
  gem: ['push'],
  docker: ['push']
};
/** curl and wget flags that send a body or a file. */
const UPLOAD_FLAGS = /^(-d|-F|-T|-X|--data(-\w+)?|--form(-string)?|--upload-file|--json|--post-(data|file)|--method|--body-(data|file))(=|$)/;
const SAFE_METHODS = /^(GET|HEAD|OPTIONS)$/i;

/** Characters that end one simple command and start the next. */
const SEPARATORS = new Set([';', '|', '&', '\n', '(', ')', '`', '{', '}']);

/** Splits a command into simple commands, each as its words. Quotes group words; separators and substitutions start a new command. */
function segments(command: string): string[][] {
  const out: string[][] = [];
  let words: string[] = [];
  let word = '';
  let has = false;
  let quote: '"' | "'" | null = null;
  let i = 0;
  const endWord = () => {
    if (has) {
      words.push(word);
    }

    word = '';
    has = false;
  };

  const endCommand = () => {
    endWord();
    if (words.length) {
      out.push(words);
    }

    words = [];
  };

  const readQuoted = (char: string) => {
    if (char === quote) {
      quote = null;
    } else if (char === '\\' && quote === '"' && i + 1 < command.length) {
      word += command[++i];
    } else {
      word += char;
    }
  };

  const readPlain = (char: string) => {
    if (char === '"' || char === "'") {
      quote = char;
      has = true;
    } else if (char === '\\') {
      word += command[++i] ?? '';
      has = true;
    } else if (SEPARATORS.has(char) || (char === '$' && command[i + 1] === '(')) {
      endCommand();
    } else if (/\s/.test(char)) {
      endWord();
    } else {
      word += char;
      has = true;
    }
  };

  for (; i < command.length; i++) {
    const read = quote ? readQuoted : readPlain;
    read(command[i]);
  }

  endCommand();

  return out;
}

/** Skips what can come before the program: variable assignments, `sudo`, `env`, `command`, `time`, `exec`, `nohup`. */
function program(words: string[]): string[] {
  let i = 0;
  while (i < words.length) {
    const word = words[i];
    if (
      /^[A-Za-z_][A-Za-z0-9_]*=/.test(word) ||
      /^(sudo|env|command|time|exec|nohup|nice|xargs)$/.test(word) ||
      (/^-/.test(word) && i > 0 && /^(sudo|env|nice|xargs)$/.test(words[i - 1]))
    ) {
      i++;
    } else {
      break;
    }
  }

  const rest = words.slice(i);
  // A path to the program counts as the program: /usr/bin/git, ./node_modules/.bin/npm.
  if (rest[0]) {
    rest[0] = rest[0].replace(/^.*\//, '');
  }

  return rest;
}

/** The git subcommand and its arguments, past global options such as `-C dir` and `-c key=value`. */
function gitCommand(args: string[]): { sub: string; rest: string[] } | null {
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) {
    i += /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path)$/.test(args[i]) ? 2 : 1;
  }

  return args[i] ? { sub: args[i], rest: args.slice(i + 1) } : null;
}

type ArgumentCheck = (pattern: RegExp) => boolean;

/** Why a git subcommand needs an OK, by subcommand, given its arguments. */
const GIT_REASONS: Record<string, (rest: string[], has: ArgumentCheck) => string | null> = {
  reset: (_, has) => (has(/^--(hard|merge|keep)$/) ? 'git reset --hard discards uncommitted work' : null),
  clean: (_, has) => (has(/^-[a-zA-Z]*f|^--force$/) ? 'git clean deletes untracked files' : null),
  checkout: (_, has) => (has(/^--$|^\.$|^--(force|source)/) || has(/^-[a-zA-Z]*f/) ? 'git checkout can overwrite uncommitted work' : null),
  restore: (_, has) => (has(/^--$|^\.$|^--(force|source)/) || has(/^-[a-zA-Z]*f/) ? 'git restore can overwrite uncommitted work' : null),
  branch: (_, has) => (has(/^-[a-zA-Z]*D|^--delete$|^-d$/) ? 'git branch -D deletes a branch' : null),
  stash: (rest) => (rest[0] === 'drop' || rest[0] === 'clear' ? `git stash ${rest[0]} discards saved work` : null),
  reflog: (rest) => (rest[0] === 'expire' || rest[0] === 'delete' ? 'git reflog expire removes the way back' : null),
  tag: (_, has) => (has(/^-[a-zA-Z]*d|^--delete$/) ? 'git tag -d deletes a tag' : null),
  worktree: (rest) => (rest[0] === 'remove' || rest[0] === 'prune' ? 'git worktree remove deletes a checkout' : null),
  config: (_, has) => (has(/^--(global|system)$/) ? 'git config changes settings outside the project' : null),
  remote: (rest) => (rest[0] && /^(add|set-url|remove|rm|rename)$/.test(rest[0]) ? 'git remote changes where code is sent' : null)
};

function gitReason(sub: string, rest: string[]): string | null {
  if (GIT_ALWAYS.has(sub)) {
    return `git ${sub} publishes or rewrites history`;
  }

  // hasOwn, so a subcommand named like an Object method ("constructor") finds nothing.
  return Object.hasOwn(GIT_REASONS, sub) ? GIT_REASONS[sub](rest, (pattern) => rest.some((arg) => pattern.test(arg))) : null;
}

/** True when a curl or wget call sends something: a body, a file, or a method that changes things. */
function sendsData(name: string, args: string[]): boolean {
  if (name === 'wget') {
    return args.some((arg) => /^--(post-(data|file)|body-(data|file))(=|$)/.test(arg) || (/^--method=/i.test(arg) && !SAFE_METHODS.test(arg.slice(9))));
  }

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (/^-X$|^--request$/.test(arg)) {
      if (!SAFE_METHODS.test(args[i + 1] ?? '')) {
        return true;
      }

      continue;
    }

    if (/^(-X|--request=)/.test(arg) && arg.length > 2) {
      if (!SAFE_METHODS.test(arg.replace(/^(-X|--request=)/, ''))) {
        return true;
      }

      continue;
    }

    if (UPLOAD_FLAGS.test(arg) || /^-[a-zA-Z]*[dFT]$/.test(arg) || /^-d./.test(arg)) {
      return true;
    }
  }

  return false;
}

/** A shell or `eval` run with a string as its command: why that string needs an OK. */
function wrappedReason(name: string, args: string[]): string | null {
  const at = name === 'eval' ? 0 : args.indexOf('-c') + 1;
  if ((name !== 'eval' && at <= 0) || !args[at]) {
    return null;
  }

  return destructiveCommand(name === 'eval' ? args.join(' ') : args[at]);
}

/** Why one simple command needs an OK. */
function commandReason(name: string, args: string[]): string | null {
  if (name === 'git') {
    const git = gitCommand(args);

    return git && gitReason(git.sub, git.rest);
  }

  if (name === 'curl' || name === 'wget') {
    return sendsData(name, args) ? `${name} sends data to another machine` : null;
  }

  if (SENDERS.has(name)) {
    return `${name} connects to another machine`;
  }

  if (name === 'rsync') {
    const isRemote = args.some((arg) => /^[^/\s-][^/\s]*:/.test(arg) || /^[^@\s]+@[^:\s]+:/.test(arg));

    return isRemote ? 'rsync copies to or from another machine' : null;
  }

  if (PUBLISHERS[name]?.length && args.some((arg) => PUBLISHERS[name].includes(arg))) {
    return `${name} ${args.find((arg) => PUBLISHERS[name].includes(arg))} publishes a package`;
  }

  // Wrappers that run a string as a command hide it from the checks above.
  return /^(sh|bash|zsh|dash|ksh|eval)$/.test(name) ? wrappedReason(name, args) : null;
}

/** Why a command needs the user's OK whatever the mode says (apart from auto), or null when it is an ordinary command. */
export function destructiveCommand(command: string): string | null {
  if (!command || !command.trim()) {
    return null;
  }

  for (const raw of segments(command)) {
    const [name, ...args] = program(raw);
    const why = name ? commandReason(name, args) : null;
    if (why) {
      return why;
    }
  }

  return null;
}
