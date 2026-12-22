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

/** Splits a command into simple commands, each as its words. Quotes group words; separators and substitutions start a new command. */
function segments(command: string): string[][] {
  const out: string[][] = [];
  let words: string[] = [];
  let word = '';
  let has = false;
  let quote: '"' | "'" | null = null;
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

  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) {
        quote = null;
      } else if (c === '\\' && quote === '"' && i + 1 < command.length) {
        word += command[++i];
      } else {
        word += c;
      }

      continue;
    }

    if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (c === '\\') {
      word += command[++i] ?? '';
      has = true;
    } else if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '(' || c === ')' || c === '`' || c === '{' || c === '}') {
      endCommand();
    } else if (c === '$' && command[i + 1] === '(') {
      endCommand();
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word += c;
      has = true;
    }
  }

  endCommand();

  return out;
}

/** Skips what can come before the program: variable assignments, `sudo`, `env`, `command`, `time`, `exec`, `nohup`. */
function program(words: string[]): string[] {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (
      /^[A-Za-z_][A-Za-z0-9_]*=/.test(w) ||
      /^(sudo|env|command|time|exec|nohup|nice|xargs)$/.test(w) ||
      (/^-/.test(w) && i > 0 && /^(sudo|env|nice|xargs)$/.test(words[i - 1]))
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

function gitReason(sub: string, rest: string[]): string | null {
  if (GIT_ALWAYS.has(sub)) {
    return `git ${sub} publishes or rewrites history`;
  }

  const has = (re: RegExp) => rest.some((a) => re.test(a));
  if (sub === 'reset') {
    return has(/^--(hard|merge|keep)$/) ? 'git reset --hard discards uncommitted work' : null;
  }

  if (sub === 'clean') {
    return has(/^-[a-zA-Z]*f|^--force$/) ? 'git clean deletes untracked files' : null;
  }

  if (sub === 'checkout' || sub === 'restore') {
    return has(/^--$|^\.$|^--(force|source)/) || has(/^-[a-zA-Z]*f/) ? `git ${sub} can overwrite uncommitted work` : null;
  }

  if (sub === 'branch') {
    return has(/^-[a-zA-Z]*D|^--delete$|^-d$/) ? 'git branch -D deletes a branch' : null;
  }

  if (sub === 'stash') {
    return rest[0] === 'drop' || rest[0] === 'clear' ? `git stash ${rest[0]} discards saved work` : null;
  }

  if (sub === 'reflog') {
    return rest[0] === 'expire' || rest[0] === 'delete' ? 'git reflog expire removes the way back' : null;
  }

  if (sub === 'tag') {
    return has(/^-[a-zA-Z]*d|^--delete$/) ? 'git tag -d deletes a tag' : null;
  }

  if (sub === 'worktree') {
    return rest[0] === 'remove' || rest[0] === 'prune' ? 'git worktree remove deletes a checkout' : null;
  }

  if (sub === 'config') {
    return has(/^--(global|system)$/) ? 'git config changes settings outside the project' : null;
  }

  if (sub === 'remote') {
    return rest[0] && /^(add|set-url|remove|rm|rename)$/.test(rest[0]) ? 'git remote changes where code is sent' : null;
  }

  return null;
}

/** True when a curl or wget call sends something: a body, a file, or a method that changes things. */
function sendsData(name: string, args: string[]): boolean {
  if (name === 'wget') {
    return args.some((a) => /^--(post-(data|file)|body-(data|file))(=|$)/.test(a) || (/^--method=/i.test(a) && !SAFE_METHODS.test(a.slice(9))));
  }

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (/^-X$|^--request$/.test(a)) {
      if (!SAFE_METHODS.test(args[i + 1] ?? '')) {
        return true;
      }

      continue;
    }

    if (/^(-X|--request=)/.test(a) && a.length > 2) {
      if (!SAFE_METHODS.test(a.replace(/^(-X|--request=)/, ''))) {
        return true;
      }

      continue;
    }

    if (UPLOAD_FLAGS.test(a) || /^-[a-zA-Z]*[dFT]$/.test(a) || /^-d./.test(a)) {
      return true;
    }
  }

  return false;
}

/** Why a command needs the user's OK whatever the mode says (apart from auto), or null when it is an ordinary command. */
export function destructiveCommand(command: string): string | null {
  if (!command || !command.trim()) {
    return null;
  }

  for (const raw of segments(command)) {
    const words = program(raw);
    const [name, ...args] = words;
    if (!name) {
      continue;
    }

    if (name === 'git') {
      const g = gitCommand(args);
      const why = g && gitReason(g.sub, g.rest);
      if (why) {
        return why;
      }
    } else if (name === 'curl' || name === 'wget') {
      if (sendsData(name, args)) {
        return `${name} sends data to another machine`;
      }
    } else if (SENDERS.has(name)) {
      return `${name} connects to another machine`;
    } else if (name === 'rsync') {
      if (args.some((a) => /^[^/\s-][^/\s]*:/.test(a) || /^[^@\s]+@[^:\s]+:/.test(a))) {
        return 'rsync copies to or from another machine';
      }
    } else if (PUBLISHERS[name]?.length && args.some((a) => PUBLISHERS[name].includes(a))) {
      return `${name} ${args.find((a) => PUBLISHERS[name].includes(a))} publishes a package`;
    }
    // Wrappers that run a string as a command hide it from the checks above.
    else if (/^(sh|bash|zsh|dash|ksh|eval)$/.test(name)) {
      const at = name === 'eval' ? 0 : args.indexOf('-c') + 1;
      if ((name === 'eval' || at > 0) && args[at]) {
        const inner = destructiveCommand(name === 'eval' ? args.join(' ') : args[at]);
        if (inner) {
          return inner;
        }
      }
    }
  }

  return null;
}
