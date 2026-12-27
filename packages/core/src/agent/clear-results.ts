import { ToolMessage } from 'langchain';
import { limitsOf } from '@mempengy/shared/limits';
import { categoryOf, clearsToOf } from '@mempengy/shared/policy';
import { textOf } from './messages';

/**
 * Old tool results are the cheapest thing to drop from a long run: a file read twenty steps ago, a search that found what it was
 * looking for, a test run that has since been fixed. The agent can run any of them again; keeping them all only fills the window
 * and, studies of agent traces find, makes the model worse at using the rest. Summarizing with a model is the last resort: this goes first.
 *
 * It works on the copy of the history sent to the model. Nothing is removed from the saved chat, and every message stays in its
 * place (only its text becomes a short note), so the summarizer's positions still line up.
 */

/** Start clearing once the history is this share of the window. Summarizing starts at 75%. */
export const CLEAR_AT = 0.45;
/**
 * Never wait past this many tokens before clearing old results, even on huge (400k–1M) context windows. Kept results are read from the
 * prompt cache at a tenth of the price or less, and every clearing restarts the cache from the first cleared result, so clearing early
 * costs more than it saves.
 */
export const CLEAR_MAX_TOKENS = 120_000;
/** The newest tool results are always kept whole. */
export const KEEP_RECENT = 10;
/**
 * The cut-off moves in steps of this many results, so the history sent stays the same for many calls in between: each move restarts the
 * prompt cache from the first newly cleared result and leaves the reasoning written before it out (see `stale-reasoning.ts`).
 */
export const STEP = 12;
/** Results shorter than this are not worth a note. */
export const MIN_CHARS = 600;

export const clearThreshold = (limit: number, at = CLEAR_AT, max = CLEAR_MAX_TOKENS): number => Math.min(Math.floor(limit * at), max);

export const clearedNote = (name: string, chars: number, detail?: string) =>
  `[Earlier ${detail ? `${name}(${detail})` : name} result cleared to save space (${chars.toLocaleString('en-US')} characters). Call ${name} again if you still need it.]`;

const clip = (text: string, max = 60) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

type ReadArgument = (key: string) => string | undefined;

const clipOrNothing = (text: string, max = 60): string | undefined => clip(text, max) || undefined;

function readDetail(str: ReadArgument, args: Record<string, unknown>): string | undefined {
  const path = str('file_path') ?? str('path');
  if (!path) {
    return undefined;
  }

  const off = typeof args.offset === 'number' ? args.offset : undefined;
  const lim = typeof args.limit === 'number' ? args.limit : undefined;

  return `${clip(path, 80)}${lineRange(off, lim)}`;
}

function lineRange(off: number | undefined, lim: number | undefined): string {
  if (off !== undefined) {
    return lim !== undefined ? `:${off}-${off + lim}` : `:${off}+`;
  }

  return lim !== undefined ? `:1-${lim}` : '';
}

function searchDetail(str: ReadArgument): string | undefined {
  const pat = str('pattern');
  const path = str('path');
  if (pat && path) {
    return `${clip(JSON.stringify(pat), 40)} in ${clip(path, 40)}`;
  }

  return pat ? clip(JSON.stringify(pat), 60) : undefined;
}

const findDetail = (str: ReadArgument) => clipOrNothing(str('glob') ?? str('pattern') ?? str('path') ?? '');

const symbolDetail = (str: ReadArgument) => clipOrNothing(str('symbol') ?? str('query') ?? str('path') ?? '');

const DETAILS: Record<string, (str: ReadArgument, args: Record<string, unknown>) => string | undefined> = {
  read_file: readDetail,
  search: searchDetail,
  ast_search: searchDetail,
  grep: searchDetail,
  find_files: findDetail,
  code_outline: findDetail,
  glob: findDetail
};

/** The shapes a feature's tool may say its old results are shortened to, with its `clearsTo`. */
const DETAILS_BY_SHAPE = { symbols: symbolDetail } as const;

/** Pulls a short, stable label for what a tool call targeted (file path, pattern, command) so the model remembers what was cleared. */
function callDetail(name: string, args: Record<string, unknown> | undefined): string | undefined {
  if (!args || typeof args !== 'object') {
    return undefined;
  }

  const str: ReadArgument = (key) => (typeof args[key] === 'string' && args[key].trim() ? args[key].trim() : undefined);
  if (Object.hasOwn(DETAILS, name)) {
    return DETAILS[name](str, args);
  }

  const shape = clearsToOf(name);
  if (shape) {
    return DETAILS_BY_SHAPE[shape](str);
  }

  if (categoryOf(name) === 'command') {
    const command = str('command');

    return command ? clip(command, 60) : undefined;
  }

  return clipOrNothing(str('file_path') ?? str('path') ?? str('query') ?? str('url') ?? str('rev') ?? str('base') ?? '');
}

interface CallLike {
  id?: unknown;
  name?: unknown;
  args?: unknown;
}

/** Maps each `tool_call_id` in the history to a compact label of its arguments. */
function callDetails(messages: readonly unknown[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const message of messages) {
    const calls = (message as { tool_calls?: CallLike[] } | undefined)?.tool_calls;
    if (!Array.isArray(calls)) {
      continue;
    }

    for (const call of calls) {
      if (typeof call?.id !== 'string' || typeof call?.name !== 'string') {
        continue;
      }

      const detail = callDetail(call.name, call.args as Record<string, unknown> | undefined);
      if (detail) {
        out.set(call.id, detail);
      }
    }
  }

  return out;
}

/** The messages with the older re-readable tool results replaced by notes. Returns the same array when there is nothing to clear. Pure. */
export function clearOldResults<
  TMessage extends { content?: unknown; name?: string; status?: string; tool_call_id?: string; id?: string; _getType?: () => string }
>(messages: TMessage[], keepRecent = KEEP_RECENT): TMessage[] {
  const tools: number[] = [];
  messages.forEach((message, i) => {
    if (message?._getType?.() === 'tool') {
      tools.push(i);
    }
  });
  const cut = Math.floor((tools.length - keepRecent) / STEP) * STEP;
  if (cut <= 0) {
    return messages;
  }

  const details = callDetails(messages);
  let changed = false;
  const out = messages.slice();
  for (const i of tools.slice(0, cut)) {
    const message = out[i];
    const name = String(message.name ?? '');
    if (!limitsOf(name).rereadable) {
      continue;
    }

    const text = textOf(message.content);
    if (text.length < MIN_CHARS || text.startsWith('[Earlier ')) {
      continue;
    }

    const callId = String(message.tool_call_id ?? '');
    out[i] = new ToolMessage({
      content: clearedNote(name, text.length, details.get(callId)),
      tool_call_id: callId,
      name,
      status: message.status === 'error' ? 'error' : 'success',
      ...(message.id ? { id: message.id } : {})
    }) as unknown as TMessage;
    changed = true;
  }

  return changed ? out : messages;
}
