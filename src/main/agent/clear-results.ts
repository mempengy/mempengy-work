import { ToolMessage } from 'langchain';
import { limitsOf } from '../../shared/limits';
import { categoryOf } from '../../shared/policy';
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
/** Never wait past this many tokens before clearing old results, even on huge (400k–1M) context windows. */
export const CLEAR_MAX_TOKENS = 60_000;
/** The newest tool results are always kept whole. */
export const KEEP_RECENT = 10;
/** The cut-off moves in steps of this many results, so the part of the history that changes stays the same for several calls (the model's prompt cache survives). */
export const STEP = 6;
/** Results shorter than this are not worth a note. */
export const MIN_CHARS = 600;

export const clearThreshold = (limit: number, at = CLEAR_AT, max = CLEAR_MAX_TOKENS): number => Math.min(Math.floor(limit * at), max);

export const clearedNote = (name: string, chars: number, detail?: string) =>
  `[Earlier ${detail ? `${name}(${detail})` : name} result cleared to save space (${chars.toLocaleString('en-US')} characters). Call ${name} again if you still need it.]`;

const clip = (s: string, max = 60) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Pulls a short, stable label for what a tool call targeted (file path, pattern, command) so the model remembers what was cleared. */
function callDetail(name: string, args: Record<string, unknown> | undefined): string | undefined {
  if (!args || typeof args !== 'object') {
    return undefined;
  }

  const str = (k: string) => (typeof args[k] === 'string' && args[k].trim() ? args[k].trim() : undefined);
  if (name === 'read_file') {
    const p = str('file_path') ?? str('path');
    if (!p) {
      return undefined;
    }

    const off = typeof args.offset === 'number' ? args.offset : undefined;
    const lim = typeof args.limit === 'number' ? args.limit : undefined;
    if (off !== undefined && lim !== undefined) {
      return `${clip(p, 80)}:${off}-${off + lim}`;
    }

    if (off !== undefined) {
      return `${clip(p, 80)}:${off}+`;
    }

    if (lim !== undefined) {
      return `${clip(p, 80)}:1-${lim}`;
    }

    return clip(p, 80);
  }

  if (name === 'search' || name === 'ast_search' || name === 'grep') {
    const pat = str('pattern');
    const p = str('path');
    if (pat && p) {
      return `${clip(JSON.stringify(pat), 40)} in ${clip(p, 40)}`;
    }

    return pat ? clip(JSON.stringify(pat), 60) : undefined;
  }

  if (name === 'find_files' || name === 'glob') {
    return clip(str('glob') ?? str('pattern') ?? str('path') ?? '', 60) || undefined;
  }

  if (categoryOf(name) === 'command') {
    return str('command') ? clip(str('command')!, 60) : undefined;
  }

  if (name === 'codegraph_explore') {
    return clip(str('query') ?? '', 60) || undefined;
  }

  if (name === 'symbols' || name === 'definition' || name === 'references') {
    return clip(str('symbol') ?? str('query') ?? str('path') ?? '', 60) || undefined;
  }

  return clip(str('file_path') ?? str('path') ?? str('url') ?? str('rev') ?? str('base') ?? '', 60) || undefined;
}

interface CallLike {
  id?: unknown;
  name?: unknown;
  args?: unknown;
}

/** Maps each `tool_call_id` in the history to a compact label of its arguments. */
function callDetails(messages: readonly unknown[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of messages) {
    const calls = (m as { tool_calls?: CallLike[] } | undefined)?.tool_calls;
    if (!Array.isArray(calls)) {
      continue;
    }

    for (const c of calls) {
      if (typeof c?.id !== 'string' || typeof c?.name !== 'string') {
        continue;
      }

      const d = callDetail(c.name, c.args as Record<string, unknown> | undefined);
      if (d) {
        out.set(c.id, d);
      }
    }
  }

  return out;
}

/** The messages with the older re-readable tool results replaced by notes. Returns the same array when there is nothing to clear. Pure. */
export function clearOldResults<M extends { content?: unknown; name?: string; status?: string; tool_call_id?: string; id?: string; _getType?: () => string }>(
  messages: M[],
  keepRecent = KEEP_RECENT
): M[] {
  const tools: number[] = [];
  messages.forEach((m, i) => {
    if (m?._getType?.() === 'tool') {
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
    const m = out[i];
    const name = String(m.name ?? '');
    if (!limitsOf(name).rereadable) {
      continue;
    }

    const text = textOf(m.content);
    if (text.length < MIN_CHARS || text.startsWith('[Earlier ')) {
      continue;
    }

    const callId = String(m.tool_call_id ?? '');
    out[i] = new ToolMessage({
      content: clearedNote(name, text.length, details.get(callId)),
      tool_call_id: callId,
      name,
      status: m.status === 'error' ? 'error' : 'success',
      ...(m.id ? { id: m.id } : {})
    }) as unknown as M;
    changed = true;
  }

  return changed ? out : messages;
}
