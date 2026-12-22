/**
 * Whether a shell command only looks at things. Plan mode refuses `bash` because a command can change anything, which also blocked
 * `ls -a; git status` and `cat file` while the model was only exploring. This accepts plain commands from a short list of readers,
 * joined by `;`, `&&`, `||` or `|`, and nothing that could write or run something else: no redirects (except to /dev/null or 2>&1),
 * no command or process substitution, no background jobs, and none of the flags that make a reader write (`sort -o`, `find -exec`,
 * `git diff --output`, `rg --pre`).
 */
export type ReadOnly = { ok: true } | { ok: false; reason: string; use?: string };

const READERS = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'wc',
  'file',
  'stat',
  'pwd',
  'echo',
  'which',
  'du',
  'df',
  'sort',
  'uniq',
  'cut',
  'tr',
  'nl',
  'basename',
  'dirname',
  'realpath',
  'tree',
  'cd',
  'true',
  'date',
  'whoami',
  'uname',
  'diff',
  'cmp',
  'shasum',
  'md5',
  'sha256sum',
  'column',
  'jq',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'find'
]);
const GIT_READS = new Set(['status', 'diff', 'log', 'show', 'blame', 'rev-parse', 'ls-files', 'shortlog', 'describe']);
const VERSIONED = new Set(['java', 'javac', 'mvn', 'gradle', 'node', 'npm', 'python', 'python3', 'go', 'cargo', 'rustc', 'git', 'pnpm', 'yarn']);
const VERSION_FLAGS = new Set(['--version', '-version', '-v', '-V', 'version']);
const FIND_WRITES = new Set(['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls']);

/** The dedicated tool that does what a refused command was after. */
const INSTEAD: Record<string, string> = {
  git: 'Use git_status, git_diff, git_log, git_show or git_blame.',
  cat: 'Use read_file (with offset and limit for a long file).',
  head: 'Use read_file with a limit.',
  tail: 'Use read_file with an offset.',
  ls: 'Use ls.',
  grep: 'Use search.',
  rg: 'Use search.',
  find: 'Use find_files.'
};

/** Splits a command into simple commands, each as its words. Null when it holds anything that is not a plain command line. */
function simpleCommands(command: string): string[][] | null {
  // Quiet output and merged error output are not writes to a file.
  const text = command.replace(/\s2>&1(?=\s|$|[;&|])/g, ' ').replace(/\s(&>|2>|1>|>)\s?\/dev\/null(?=\s|$|[;&|])/g, ' ');
  if (/`|\$\(|\$\{|<\(|>\(/.test(text)) {
    return null;
  }

  const commands: string[][] = [];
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
    if (!words.length) {
      return false;
    }

    commands.push(words);
    words = [];

    return true;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) {
        quote = null;
      } else {
        word += c;
      }

      continue;
    }

    if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (c === '\\') {
      word += text[++i] ?? '';
      has = true;
    } else if (c === '>' || c === '<') {
      return null;
    } else if (c === '&') {
      if (text[i + 1] !== '&') {
        return null;
      } // a background job

      if (!endCommand()) {
        return null;
      }

      i++;
    } else if (c === '|') {
      if (!endCommand()) {
        return null;
      }

      if (text[i + 1] === '|') {
        i++;
      }
    } else if (c === ';' || c === '\n') {
      endCommand(); // an empty piece, as in "a;;" or a trailing newline, is harmless
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word += c;
      has = true;
    }
  }

  if (quote) {
    return null;
  }

  endCommand();

  return commands.length ? commands : null;
}

function readerProblem(words: string[]): string | null {
  const [name, ...args] = words;
  if (!name || /[/=]/.test(name)) {
    return name?.includes('=') ? 'it sets a variable before the command' : `${name} is a path to a program, not one of the read-only commands`;
  }

  if (args.length === 1 && VERSIONED.has(name) && VERSION_FLAGS.has(args[0])) {
    return null;
  }

  if (name === 'git') {
    let rest = args;
    if (rest[0] === '-C' && rest.length > 2) {
      rest = rest.slice(2);
    }

    if (!rest[0] || !GIT_READS.has(rest[0])) {
      return `git ${rest[0] ?? ''} is not a read (allowed: ${[...GIT_READS].join(', ')})`.replace('  ', ' ');
    }

    const bad = rest.find((a) => /^--(output|ext-diff|textconv|exec-path)(=|$)/.test(a) || a === '-O' || /^-O./.test(a));

    return bad ? `git ${bad} can write or run a program` : null;
  }

  if (!READERS.has(name)) {
    return `${name} is not one of the read-only commands`;
  }

  if (name === 'find') {
    const bad = args.find((a) => FIND_WRITES.has(a));

    return bad ? `find ${bad} changes or runs something` : null;
  }

  if (name === 'sort' && args.some((a) => a === '-o' || a.startsWith('--output') || /^-[a-zA-Z]*o/.test(a))) {
    return 'sort -o writes a file';
  }

  if ((name === 'rg' || name === 'grep' || name === 'egrep' || name === 'fgrep') && args.some((a) => a.startsWith('--pre'))) {
    return `${name} --pre runs a program`;
  }

  return null;
}

export function readOnlyCommand(command: string): ReadOnly {
  const commands = simpleCommands(command);
  if (!commands) {
    return { ok: false, reason: 'it has a redirect, a background job or a substitution (backticks, $(...)), which can write or run something' };
  }

  for (const words of commands) {
    const problem = readerProblem(words);
    if (problem) {
      return { ok: false, reason: problem, use: INSTEAD[words[0]] };
    }
  }

  return { ok: true };
}
