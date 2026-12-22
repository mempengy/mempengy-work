import { randomUUID } from 'node:crypto';
import { createMiddleware, ToolMessage } from 'langchain';
import { limitsOf } from '../../shared/limits';
import { effectOf } from '../../shared/policy';
import { KEEP_RECENT } from './clear-results';
import { staleMessage } from './file-stamps';
import { textOf } from './messages';
import { inWorkspace } from './workspace-path';
import { foldersOf, rootFor } from './roots';

interface CallLike {
  id?: unknown;
  name?: unknown;
  args?: Record<string, unknown>;
}

interface MsgLike {
  _getType?: () => string;
  name?: unknown;
  status?: unknown;
  content?: unknown;
  tool_call_id?: unknown;
  tool_calls?: CallLike[];
}

const DEDUP_PREFIX = '[Unchanged since your recent read_file';

function readKey(args: Record<string, unknown> | undefined): string | null {
  const p = typeof args?.file_path === 'string' ? args.file_path : typeof args?.path === 'string' ? args.path : '';
  if (!p) {
    return null;
  }

  const off = typeof args?.offset === 'number' ? args.offset : '';
  const lim = typeof args?.limit === 'number' ? args.limit : '';

  return `${p.replace(/^\/+/, '')}\0${off}\0${lim}`;
}

/**
 * True when an identical `read_file` call already succeeded within the last `KEEP_RECENT` tool results (so it is still
 * verbatim in the model's context, never cleared by `clearOldResults`), and no mutating tool ran after it.
 */
export function hasRecentUnchangedRead(messages: readonly unknown[], args: Record<string, unknown>): boolean {
  const target = readKey(args);
  if (!target) {
    return false;
  }

  const callArgs = new Map<string, Record<string, unknown>>();
  const toolIndices: number[] = [];
  messages.forEach((raw, i) => {
    const m = raw as MsgLike | undefined;
    if (Array.isArray(m?.tool_calls)) {
      for (const c of m.tool_calls) {
        if (typeof c?.id === 'string' && c.args && typeof c.args === 'object') {
          callArgs.set(c.id, c.args);
        }
      }
    }

    if (m?._getType?.() === 'tool') {
      toolIndices.push(i);
    }
  });

  const recent = toolIndices.slice(-KEEP_RECENT);
  for (let i = recent.length - 1; i >= 0; i--) {
    const m = messages[recent[i]] as MsgLike;
    const name = String(m.name ?? '');
    // Any tool that can modify files invalidates earlier reads (bash may also modify files).
    if (limitsOf(name).changes || effectOf(name) === 'shell') {
      return false;
    }

    if (name !== 'read_file' || m.status === 'error') {
      continue;
    }

    const text = textOf(m.content);
    if (text.startsWith('[Earlier ') || text.startsWith(DEDUP_PREFIX) || /^Error/i.test(text)) {
      continue;
    }

    const id = typeof m.tool_call_id === 'string' ? m.tool_call_id : '';
    const prev = callArgs.get(id);
    if (prev && readKey(prev) === target) {
      return true;
    }
  }

  return false;
}

/**
 * Skips redundant `read_file` calls when the exact same file range was already read in the recent uncapped window,
 * no mutating tool ran in between, and the file has not changed on disk.
 */
export function dedupeReads() {
  return createMiddleware({
    name: 'dedupeReads',
    wrapToolCall: async (request, handler) => {
      if (request.toolCall.name !== 'read_file') {
        return handler(request);
      }

      const args = (request.toolCall.args ?? {}) as Record<string, unknown>;
      const cfg = (request.runtime as { configurable?: { workspace?: string; folders?: string[]; thread_id?: unknown } } | undefined)?.configurable;
      const workspace = cfg?.workspace;
      const shown = typeof args.file_path === 'string' ? args.file_path : typeof args.path === 'string' ? args.path : '';
      const messages = (request.state as { messages?: unknown[] } | undefined)?.messages;
      if (workspace && shown && Array.isArray(messages) && hasRecentUnchangedRead(messages, args)) {
        try {
          const at = rootFor(workspace, foldersOf({ configurable: cfg }), shown);
          const abs = inWorkspace(at.root, at.path);
          const thread = cfg?.thread_id ? String(cfg.thread_id) : '';
          if (staleMessage(abs, shown, thread) === null) {
            return new ToolMessage({
              content: `${DEDUP_PREFIX} of ${shown}. Refer to that earlier result instead of re-reading it.]`,
              tool_call_id: request.toolCall.id ?? randomUUID(),
              name: 'read_file',
              status: 'success'
            });
          }
        } catch {
          // Path outside workspace or unreadable: let the real tool handle it.
        }
      }

      return handler(request);
    }
  });
}
