/**
 * Whether a shell command only looks at things. Plan mode refuses `bash` because a command can change anything, which also blocked
 * `ls -a; git status` and `cat file` while the model was only exploring. This accepts plain commands from a short list of readers,
 * joined by `;`, `&&`, `||` or `|`, and nothing that could write or run something else: no redirects (except to /dev/null or 2>&1),
 * no command or process substitution, no background jobs, and none of the flags that make a reader write (`sort -o`, `find -exec`,
 * `git diff --output`, `rg --pre`).
 */
import { toolsReplacing } from '@mempengy/shared/policy';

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

/** The dedicated tool that does what a refused command was after. A feature's tools that replace a command are added in `insteadOf`. */
const INSTEAD: Record<string, string> = {
  cat: 'Use read_file (with offset and limit for a long file).',
  head: 'Use read_file with a limit.',
  tail: 'Use read_file with an offset.',
  ls: 'Use ls.',
  grep: 'Use search.',
  rg: 'Use search.',
  find: 'Use find_files.'
};

/** What to use in place of a refused command: the core's tool, or the tools features say replace it. */
function insteadOf(command: string): string | undefined {
  if (Object.hasOwn(INSTEAD, command)) {
    return INSTEAD[command];
  }

  const tools = toolsReplacing(command);
  if (tools.length < 2) {
    return tools.length ? `Use ${tools[0]}.` : undefined;
  }

  return `Use ${tools.slice(0, -1).join(', ')} or ${tools[tools.length - 1]}.`;
}

export interface SimpleCommand {
  words: string[];
  /** It reads the output of the command before it. */
  isPiped: boolean;
}

/** Splits a command into simple commands, each as its words. Null when it holds anything that is not a plain command line. */
export function simpleCommands(command: string): SimpleCommand[] | null {
  // Quiet output and merged error output are not writes to a file.
  const text = command.replace(/\s2>&1(?=\s|$|[;&|])/g, ' ').replace(/\s(&>|2>|1>|>)\s?\/dev\/null(?=\s|$|[;&|])/g, ' ');
  if (/`|\$\(|\$\{|<\(|>\(/.test(text)) {
    return null;
  }

  const list = new CommandList();
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        list.add(char);
      }
    } else if (char === '"' || char === "'") {
      quote = char;
      list.add('');
    } else if (char === '\\') {
      list.add(text[++i] ?? '');
    } else {
      const extra = readPlain(list, char, text[i + 1]);
      if (extra === null) {
        return null;
      }

      i += extra;
    }
  }

  if (quote) {
    return null;
  }

  list.endCommand();

  return list.commands.length ? list.commands : null;
}

/** Gathers characters into words, and words into commands, as the line is read. */
class CommandList {
  readonly commands: SimpleCommand[] = [];
  private isNextPiped = false;
  private words: string[] = [];
  private word = '';
  private hasWord = false;

  /** An empty `text` still starts a word, so `""` is one. */
  add(text: string): void {
    this.word += text;
    this.hasWord = true;
  }

  endWord(): void {
    if (this.hasWord) {
      this.words.push(this.word);
    }

    this.word = '';
    this.hasWord = false;
  }

  pipeNext(): void {
    this.isNextPiped = true;
  }

  /** False when there was no command to end. */
  endCommand(): boolean {
    this.endWord();
    if (!this.words.length) {
      return false;
    }

    this.commands.push({ words: this.words, isPiped: this.isNextPiped });
    this.words = [];
    this.isNextPiped = false;

    return true;
  }
}

/** Reads a character outside quotes. Returns how many more it used up, or null when the line can write or run something. */
function readPlain(list: CommandList, char: string, next: string | undefined): number | null {
  if (char === '>' || char === '<') {
    return null;
  }

  if (char === '&') {
    // A single one starts a background job.
    return next === '&' && list.endCommand() ? 1 : null;
  }

  if (char === '|') {
    if (!list.endCommand()) {
      return null;
    }

    if (next === '|') {
      return 1;
    }

    list.pipeNext();

    return 0;
  }

  if (char === ';' || char === '\n') {
    list.endCommand(); // an empty piece, as in "a;;" or a trailing newline, is harmless
  } else if (/\s/.test(char)) {
    list.endWord();
  } else {
    list.add(char);
  }

  return 0;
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
    return gitProblem(args);
  }

  return READERS.has(name) ? writingFlagProblem(name, args) : `${name} is not one of the read-only commands`;
}

function gitProblem(args: string[]): string | null {
  const rest = args[0] === '-C' && args.length > 2 ? args.slice(2) : args;
  if (!rest[0] || !GIT_READS.has(rest[0])) {
    return `git ${rest[0] ?? ''} is not a read (allowed: ${[...GIT_READS].join(', ')})`.replace('  ', ' ');
  }

  const bad = rest.find((arg) => /^--(output|ext-diff|textconv|exec-path)(=|$)/.test(arg) || arg === '-O' || /^-O./.test(arg));

  return bad ? `git ${bad} can write or run a program` : null;
}

const SEARCHERS = new Set(['rg', 'grep', 'egrep', 'fgrep']);

/** A flag that makes an otherwise reading command write a file or run a program. */
function writingFlagProblem(name: string, args: string[]): string | null {
  if (name === 'find') {
    const bad = args.find((arg) => FIND_WRITES.has(arg));

    return bad ? `find ${bad} changes or runs something` : null;
  }

  if (name === 'sort' && args.some((arg) => arg === '-o' || arg.startsWith('--output') || /^-[a-zA-Z]*o/.test(arg))) {
    return 'sort -o writes a file';
  }

  if (SEARCHERS.has(name) && args.some((arg) => arg.startsWith('--pre'))) {
    return `${name} --pre runs a program`;
  }

  return null;
}

export function readOnlyCommand(command: string): ReadOnly {
  const commands = simpleCommands(command);
  if (!commands) {
    return { ok: false, reason: 'it has a redirect, a background job or a substitution (backticks, $(...)), which can write or run something' };
  }

  for (const { words } of commands) {
    const problem = readerProblem(words);
    if (problem) {
      return { ok: false, reason: problem, use: insteadOf(words[0]) };
    }
  }

  return { ok: true };
}
