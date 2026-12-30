// Files a chat makes on a computer that goes away. The chat is told to put what the person should keep in an `outputs` folder; after each turn
// the server reads that folder over the computer's own file access and stores each file as an artifact, under the person's storage
// limits. The computer never holds a storage credential and never reaches the store: the server fetches, as the owner.
import { posix } from 'node:path';
import type { FileFormat } from '@mempengy/shared/ipc';

/** A value as one word for a shell. */
const quoted = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** The folder, inside the chat's main folder, whose files are kept. */
export const OUTPUTS_FOLDER = 'outputs';

/** Files taken from the folder in one turn, and how deep below it they are looked for. */
export const MAX_OUTPUT_FILES = 40;
const SEARCH_DEPTH = 4;
/** The most one file may hold, the same as any file the app keeps. */
const MAX_FILE_BYTES = 30 * 1024 * 1024;

/** The most text kept beside a file for search and for reading it without opening it. */
const MAX_TEXT_CHARS = 50_000;

/** A file in the outputs folder, by where it is and what it was when it was looked at. */
export interface OutputFile {
  /** Absolute, on the computer. */
  path: string;
  /** Below the outputs folder, with `/`. */
  relativePath: string;
  size: number;
  modifiedAt: number;
}

/** What the server does for one chat: reads the folder and stores the files that are new or changed since the last time. */
export interface OutputsPublisher {
  publish(folders: string[]): Promise<OutputsResult>;
  /**
   * Whether this chat's earlier turns ran on another start of the computer, so what they made is gone. The first call after a start
   * says yes once and remembers it on the computer itself, so it holds across server restarts. False when it cannot tell.
   */
  isFreshComputer(): Promise<boolean>;
}

export interface OutputsResult {
  /** Titles of the files stored this time. */
  published: string[];
  /** What could not be kept, each in a sentence for the model. */
  problems: string[];
}

/** Written for `sh`: one line for each file, `size modified-seconds path`. */
const SCRIPT = [
  'if stat -c "%s %Y %n" / >/dev/null 2>&1; then',
  '  stat_format=gnu',
  'else',
  '  stat_format=bsd',
  'fi',
  'for folder in "$@"; do',
  `  if [ -d "$folder/${OUTPUTS_FOLDER}" ]; then`,
  `    if [ "$stat_format" = gnu ]; then find "$folder/${OUTPUTS_FOLDER}" -maxdepth ${SEARCH_DEPTH} -type f -exec stat -c "%s %Y %n" {} + 2>/dev/null;`,
  `    else find "$folder/${OUTPUTS_FOLDER}" -maxdepth ${SEARCH_DEPTH} -type f -exec stat -f "%z %m %N" {} + 2>/dev/null; fi`,
  '  fi',
  'done'
].join('\n');

/** The shell command that lists the outputs of these folders. Reads only. */
export const outputsCommand = (folders: string[]): string => `set -- ${folders.map(quoted).join(' ')}\n${SCRIPT}`;

/** The files the command printed. A hidden file, a line that is not one, and anything past the limit are left out. */
export function parseOutputs(output: string, folders: string[]): OutputFile[] {
  const found: OutputFile[] = [];
  for (const line of output.split('\n')) {
    const match = /^(\d+) (\d+) (\/.+)$/.exec(line);
    const folder = match && folders.find((candidate) => match[3].startsWith(`${candidate.replace(/\/+$/, '')}/${OUTPUTS_FOLDER}/`));
    if (!match || !folder) {
      continue;
    }

    const relativePath = posix.relative(`${folder.replace(/\/+$/, '')}/${OUTPUTS_FOLDER}`, match[3]);
    if (relativePath.startsWith('..') || relativePath.split('/').some((part) => part.startsWith('.'))) {
      continue;
    }

    found.push({ path: match[3], relativePath, size: Number(match[1]), modifiedAt: Number(match[2]) });
  }

  return found.sort((first, second) => first.relativePath.localeCompare(second.relativePath)).slice(0, MAX_OUTPUT_FILES);
}

/** What the file is called in the chat: its path without the extension, the folders joined with a `›`. */
export function titleOf(relativePath: string): string {
  const withoutExtension = relativePath.slice(0, relativePath.length - posix.extname(relativePath).length) || relativePath;

  return withoutExtension.split('/').join(' › ');
}

/** The format the file is kept as: its extension, in lower case, or `bin` when it has none that is plain. */
export function formatOf(relativePath: string): FileFormat {
  const extension = posix.extname(relativePath).slice(1).toLowerCase();

  return /^[a-z0-9]{1,8}$/.test(extension) ? extension : 'bin';
}

/** The text of a file the person can read as text, or empty for one that is not. */
export function textOfFile(bytes: Uint8Array): string {
  if (bytes.subarray(0, 8000).includes(0)) {
    return '';
  }

  return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, MAX_TEXT_CHARS * 2)).slice(0, MAX_TEXT_CHARS);
}

export interface PublishOutputsDeps {
  /** The chat's files that are listed, and a way to read one. */
  list(folders: string[]): Promise<OutputFile[]>;
  read(path: string): Promise<Uint8Array>;
  /** Stores a file as an artifact of the chat, replacing the one of that title and format as a new version. */
  store(file: { title: string; format: FileFormat; bytes: Uint8Array; markdown: string }): Promise<void>;
  /** What each file was when it was last stored, kept between turns by the caller. */
  seen: Map<string, string>;
}

/** Stores the files that are new or changed. A file that cannot be kept is reported and does not stop the others. */
export async function publishOutputs(deps: PublishOutputsDeps, folders: string[]): Promise<OutputsResult> {
  const result: OutputsResult = { published: [], problems: [] };
  for (const file of await deps.list(folders)) {
    const signature = `${file.size}:${file.modifiedAt}`;
    if (deps.seen.get(file.path) === signature) {
      continue;
    }

    try {
      if (file.size > MAX_FILE_BYTES) {
        throw new Error('larger than 30 MB, which is the most that is kept');
      }

      const bytes = await deps.read(file.path);
      const title = titleOf(file.relativePath);
      await deps.store({ title, format: formatOf(file.relativePath), bytes, markdown: textOfFile(bytes) });
      deps.seen.set(file.path, signature);
      result.published.push(title);
    } catch (e) {
      // Remembered too, so a file that cannot be kept is reported once and not after every turn.
      deps.seen.set(file.path, signature);
      result.problems.push(`${OUTPUTS_FOLDER}/${file.relativePath}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return result;
}

/** What stands in the chat's instructions while its computer is temporary. The same text every turn, so the prompt cache holds. */
export function outputsInstructions(): string {
  return [
    `Put every file the user should keep (a report, a table, an image, an export) in the \`${OUTPUTS_FOLDER}\` folder of your main folder.`,
    'When a turn ends, the files there are stored and appear among the chat\u2019s files; a changed file is stored as a new version.',
    `If your main folder is a git repository, add \`${OUTPUTS_FOLDER}/\` to its \`.git/info/exclude\` so it is not committed.`,
    'A file larger than 30 MB, or empty, is not kept.'
  ].join(' ');
}

/** Where on the computer a chat's mark is kept: beside the projects, not in a repository, so it goes when the computer's files do. */
export const FRESH_MARK_FOLDER = '.pengy/chats';

/**
 * Written for `sh`. It prints `fresh` the first time it runs for a chat on a start of the computer, and `seen` after. The chat's id is
 * given as a word of its own and cut down to letters and digits, so nothing in it reaches the shell.
 */
export function freshComputerCommand(root: string, chatId: string): string {
  const name = chatId.replace(/[^A-Za-z0-9]/g, '').slice(0, 64) || 'chat';

  return [
    `mark=${quoted(`${root.replace(/\/+$/, '')}/${FRESH_MARK_FOLDER}/${name}`)}`,
    'if [ -e "$mark" ]; then echo seen; else mkdir -p "$(dirname "$mark")" && : > "$mark" && echo fresh; fi'
  ].join('\n');
}

/** What the model is told when its earlier turns ran on a computer that is gone. */
export function freshComputerNote(isCode: boolean): string {
  return [
    'This computer was started again since your earlier turns in this chat: what you made on it before is gone, repositories and the outputs folder included.',
    'Files you kept as the chat\u2019s files are still there for the user.',
    isCode ? 'Work you pushed is on your branch: clone the repository again and check it out if you need it.' : 'Make again what you still need.'
  ].join(' ');
}

/** What the model is told when some files could not be kept. */
export function outputsProblemsNote(problems: string[]): string {
  return [
    `Some files in ${OUTPUTS_FOLDER}/ could not be stored, and will be lost when this computer stops:`,
    ...problems.map((problem) => `- ${problem}`),
    'Fix what you can (make the file smaller, or not empty), or tell the user which file could not be kept and why.'
  ].join('\n');
}
