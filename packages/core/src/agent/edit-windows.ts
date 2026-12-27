import { createMiddleware } from 'langchain';
import { textOf, toolMessagesOf } from './messages';
import { filesFor, type Workspace } from '../workspace';
import { backendPathOf, filesScopeOf, rootFor } from './roots';

/**
 * After an edit the model usually reads the file again to see what it now says, which costs a call and a full window. The edit's own
 * result shows the changed lines instead, numbered as read_file numbers them, so the next edit can copy the real text at once.
 */

/** Lines kept around each changed region. */
export const CONTEXT_LINES = 3;
/** The most lines shown for one edit call, all regions together. */
export const MAX_SHOWN_LINES = 40;
/** A file this big is not searched for the changed text. */
const MAX_FILE_CHARS = 1_000_000;

interface LineRange {
  /** 1-based, inclusive. */
  from: number;
  to: number;
}

const lineOfIndex = (text: string, index: number): number => text.slice(0, index).split('\n').length;

/** Where each replacement text stands in the file, as line ranges with context, merged where they touch. Empty texts are skipped. */
export function changedRanges(text: string, replacements: readonly string[], context = CONTEXT_LINES): LineRange[] {
  const lineCount = text.split('\n').length;
  const ranges: LineRange[] = [];
  let cursor = 0;
  for (const replacement of replacements) {
    if (!replacement) {
      continue;
    }

    let index = text.indexOf(replacement, cursor);
    if (index < 0) {
      index = text.indexOf(replacement);
    }

    if (index < 0) {
      continue;
    }

    cursor = index + replacement.length;
    const from = lineOfIndex(text, index);
    const to = from + replacement.replace(/\n$/, '').split('\n').length - 1;
    ranges.push({ from: Math.max(1, from - context), to: Math.min(lineCount, to + context) });
  }

  ranges.sort((first, second) => first.from - second.from);
  const merged: LineRange[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.from <= last.to + 1) {
      last.to = Math.max(last.to, range.to);
    } else {
      merged.push({ ...range });
    }
  }

  return merged;
}

const numbered = (lines: string[], lineNumber: number) => `${String(lineNumber).padStart(6)}\t${lines[lineNumber - 1]}`;

/** The changed regions of `text`, numbered, within `maxLines`. Empty when none of the replacements can be found. */
export function editWindows(text: string, replacements: readonly string[], maxLines = MAX_SHOWN_LINES): string {
  if (text.length > MAX_FILE_CHARS) {
    return '';
  }

  const ranges = changedRanges(text, replacements);
  if (!ranges.length) {
    return '';
  }

  const lines = text.split('\n');
  const out: string[] = [];
  let budget = maxLines;
  for (const range of ranges) {
    if (budget <= 0) {
      out.push('…');
      break;
    }

    if (out.length) {
      out.push('…');
    }

    const shownTo = Math.min(range.to, range.from + budget - 1);
    for (let lineNumber = range.from; lineNumber <= shownTo; lineNumber++) {
      out.push(numbered(lines, lineNumber));
    }

    budget -= shownTo - range.from + 1;
    if (shownTo < range.to) {
      out.push(`… (${range.to - shownTo} more changed lines; read_file with a range to see them)`);
      break;
    }
  }

  return out.join('\n');
}

type EditArgs = { file_path?: unknown; path?: unknown; new_string?: unknown; edits?: unknown };

/** The file an edit call names, and the texts it put in. */
function editTarget(name: string, args: EditArgs): { path: string; replacements: string[] } | null {
  if (name === 'edit_file' && typeof args.file_path === 'string' && typeof args.new_string === 'string') {
    return { path: args.file_path, replacements: [args.new_string] };
  }

  if (name === 'multi_edit' && typeof args.path === 'string' && Array.isArray(args.edits)) {
    const replacements = (args.edits as { new_string?: unknown }[]).flatMap((edit) => (typeof edit?.new_string === 'string' ? [edit.new_string] : []));

    return { path: args.path, replacements };
  }

  return null;
}

const isFailure = (text: string) => /^(Error|Refused|Edit \d+:)/.test(text.trim());

/** Adds the changed lines to a successful edit_file or multi_edit result, read back through the workspace the edit was made in. */
export function showEditedLines(files: Workspace['files'] = filesFor) {
  return createMiddleware({
    name: 'showEditedLines',
    wrapToolCall: async (request, handler) => {
      const target = editTarget(request.toolCall.name, (request.toolCall.args ?? {}) as EditArgs);
      const result = await handler(request);
      const config = (request.runtime as { configurable?: { workspace?: string; folders?: string[] } } | undefined)?.configurable;
      if (!target || !config?.workspace) {
        return result;
      }

      const messages = toolMessagesOf(result).filter((message) => message.status !== 'error' && !isFailure(textOf(message.content)));
      if (!messages.length) {
        return result;
      }

      try {
        const scope = filesScopeOf(request.runtime);
        const backendPath = backendPathOf(rootFor(scope.workspace, scope.folders, target.path), target.path);
        const backend = files(scope);
        const fileStat = await backend.stat(backendPath);
        const [download] = fileStat && fileStat.size <= MAX_FILE_CHARS ? await backend.downloadFiles([backendPath]) : [];
        const shown = download?.content ? editWindows(Buffer.from(download.content).toString('utf8'), target.replacements) : '';
        if (!shown) {
          return result;
        }

        for (const message of messages) {
          message.content = `${textOf(message.content)}\n\nThe changed lines now read:\n${shown}`;
        }
      } catch {
        // The edit stands; the lines are only a convenience.
      }

      return result;
    }
  });
}
